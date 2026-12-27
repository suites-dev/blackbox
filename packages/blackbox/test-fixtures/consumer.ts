import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'vitest';
import { skillModule } from '../src/skills.js';

export const packageDirectory = fileURLToPath(skillModule.packageRoot);
const cliDirectory = fileURLToPath(new URL('../', import.meta.resolve('@suites/blackbox-cli/run')));

export async function consumer({ onTestFinished }: TestContext): Promise<string> {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'blackbox-main-consumer-')));
  onTestFinished(async () => rm(project, { recursive: true, force: true }));
  await writeFile(
    join(project, 'package.json'),
    JSON.stringify({
      name: 'main-consumer',
      dependencies: {
        '@suites/blackbox': '0.0.1-alpha.0',
        '@suites/blackbox-cli': '0.0.1-alpha.0',
      },
    }),
  );
  const main = join(project, 'node_modules/@suites/blackbox');
  await mkdir(main, { recursive: true });
  for (const file of ['package.json', 'dist', 'skills']) {
    await cp(join(packageDirectory, file), join(main, file), { recursive: true });
  }
  // Select only this consumer's modules, never the source checkout's adapters.
  await symlink(join(packageDirectory, 'node_modules'), join(main, 'node_modules'), 'dir');
  const cli = join(project, 'node_modules/@suites/blackbox-cli');
  await mkdir(cli);
  for (const file of ['package.json', 'bin', 'dist']) {
    await cp(join(cliDirectory, file), join(cli, file), { recursive: true });
  }
  await symlink(join(cliDirectory, 'node_modules'), join(cli, 'node_modules'), 'dir');
  return join(cli, 'bin/run.js');
}
