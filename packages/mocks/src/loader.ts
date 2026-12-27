import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { check, dependencyName, record, validateMock, type MockDefinition } from './definition.js';

const run = promisify(execFile);

// Trusted project code executes in a bounded child. The caller accepts only validated data.
const loader = `
  const { validateMock } = await import(process.argv[2]);
  const exports = await import(process.argv[1]);
  const result = Object.entries(exports).map(([key,value]) => [key,validateMock(value)]);
  process.stdout.write(JSON.stringify(Object.fromEntries(result)));
`;
export async function loadMocks(input: {
  readonly projectDirectory: string;
  readonly dependency: string;
}): Promise<Readonly<Record<string, MockDefinition>>> {
  const { dependency } = input;
  dependencyName(dependency);
  const root = await realpath(input.projectDirectory);
  const file = join(root, '.blackbox', 'mocks', dependency + '.ts');
  try {
    const info = await lstat(file);
    check(info.isFile() && info.size <= 65_536 && (await realpath(file)) === file);
    const { stdout } = await run(
      process.execPath,
      [
        '--experimental-strip-types',
        '--max-old-space-size=96',
        '--input-type=module',
        '--eval',
        loader,
        pathToFileURL(file).href,
        new URL('../dist/definition.js', import.meta.url).href,
      ],
      { cwd: root, timeout: 5000, maxBuffer: 262_144, killSignal: 'SIGKILL', env: {} },
    );
    const values: unknown = JSON.parse(stdout);
    record(values);
    const result: Record<string, MockDefinition> = {};
    check(Object.keys(values).length > 0 && Object.keys(values).length <= 64);
    for (const [key, value] of Object.entries(values)) {
      check(
        /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/u.test(key) &&
          !['default', 'then', 'constructor', 'prototype'].includes(key),
      );
      const definition = validateMock(value);
      check(definition.dependency === dependency);
      result[key] = definition;
    }
    return Object.freeze(result);
  } catch {
    throw new Error(`Could not load named HTTP mocks for ${dependency}`);
  }
}
