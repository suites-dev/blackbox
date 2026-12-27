import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { check } from './definition.js';

const sources = {
  Dockerfile: '../runtime/Dockerfile',
  '.dockerignore': '../runtime/dockerignore',
  'package.json': '../runtime/package.json.template',
  'package-lock.json': '../runtime/package-lock.json.template',
  'server.mjs': '../runtime/server.mjs.template',
  'definition.js': '../dist/definition.js',
};

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

export async function installRuntime(projectDirectory: string): Promise<'installed' | 'unchanged'> {
  let root = await realpath(projectDirectory);
  for (const name of ['.blackbox', 'mocks']) {
    root = join(root, name);
    if (!(await exists(root))) {
      await mkdir(root, { mode: 0o700 });
    }
    check((await lstat(root)).isDirectory());
  }
  const directory = join(root, 'runtime');
  const files = await Promise.all(
    Object.entries(sources).map(async ([name, source]) => ({
      name,
      data: await readFile(new URL(source, import.meta.url)),
    })),
  );
  if (await exists(directory)) {
    check((await lstat(directory)).isDirectory());
    check((await readdir(directory)).length === files.length);
    for (const { name, data } of files) {
      const path = join(directory, name);
      const info = await lstat(path);
      check(info.isFile() && info.size === data.length && data.equals(await readFile(path)));
    }
    return 'unchanged';
  }
  const staging = await mkdtemp(join(root, '.runtime-'));
  try {
    for (const { name, data } of files) {
      await writeFile(join(staging, name), data, { flag: 'wx', mode: 0o600 });
    }
    await rename(staging, directory);
    return 'installed';
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
