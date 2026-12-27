import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadMocks } from './loader.js';
import { installRuntime } from './install.js';
import { httpMock } from './definition.js';

let project: string;
let directory: string;
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), 'blackbox-mocks-'));
  directory = join(project, '.blackbox', 'mocks');
  await mkdir(directory, { recursive: true });
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

it('installs a complete standalone Docker context once and refuses changed content', async () => {
  expect(await installRuntime(project)).toBe('installed');
  const runtime = join(directory, 'runtime');
  expect((await readdir(runtime)).sort()).toEqual([
    '.dockerignore',
    'Dockerfile',
    'definition.js',
    'package-lock.json',
    'package.json',
    'server.mjs',
  ]);
  expect(await installRuntime(project)).toBe('unchanged');
  await writeFile(join(runtime, 'Dockerfile'), 'local edit');
  await expect(installRuntime(project)).rejects.toThrow();
  expect(await readFile(join(runtime, 'Dockerfile'), 'utf8')).toBe('local edit');
});

it('refuses linked project files and runtime directories', async () => {
  await symlink(project, join(directory, 'runtime'));
  await expect(installRuntime(project)).rejects.toThrow();
  await writeFile(
    join(project, 'source.ts'),
    'export const paid = ' + JSON.stringify(httpMock('pay').post('/charge').reply(200, {})),
  );
  await symlink(join(project, 'source.ts'), join(directory, 'pay.ts'));
  await expect(loadMocks({ projectDirectory: project, dependency: 'pay' })).rejects.toThrow();
});

it('loads only named, dependency-scoped, inert TypeScript exports', async () => {
  const load = () => loadMocks({ projectDirectory: project, dependency: 'pay' });
  const source = join(directory, 'pay.ts');
  const result = httpMock('pay').post('/charge').reply(201, { ok: true });
  await writeFile(source, 'export const paid: unknown = ' + JSON.stringify(result));
  expect(await load()).toEqual({ paid: result });
  for (const bad of [
    'export default ' + JSON.stringify(result),
    'export const bad = ' + JSON.stringify({ ...result, dependency: 'other' }),
    'export const bad = () => 1',
    'throw new Error("synthetic-private-canary")',
    'export const bad = ' + JSON.stringify(result) + ';console.log("x".repeat(300000))',
  ]) {
    await writeFile(source, bad);
    await expect(load()).rejects.toThrow(/^Could not load named HTTP mocks for pay$/u);
  }
});
