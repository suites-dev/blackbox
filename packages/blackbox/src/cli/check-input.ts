import { lstat, opendir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseCatalogYaml } from '@suites/blackbox-catalog';
import { readDocument } from './project-file.js';

export const folder = '.blackbox/discovery';
const rootFile = 'blackbox.config.yaml';

// The catalog identifier is also a portable, single filename segment here.
// Never normalize two public identifiers into the same inventory path.
function safeKey(key: string) {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(key) &&
    !key.endsWith('.') &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(key)
  );
}

export function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export class InputProblem extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function inventoryKeys() {
  const files = new Set<string>();
  let directories = 0;
  const root = await realpath('.');
  for (const name of ['.blackbox', folder]) {
    const path = resolve(root, name);
    const stat = await lstat(path).catch((error: unknown) => {
      if (missing(error)) {
        return null;
      }
      throw error;
    });
    if (!stat) {
      return { files, directories };
    }
    if (!stat.isDirectory() || (await realpath(path)) !== path) {
      throw new InputProblem(
        'unsafe-directory',
        'Use real project directories for .blackbox/discovery without symlinks.',
      );
    }
  }
  let count = 0;
  for await (const file of await opendir(resolve(root, folder))) {
    if (++count > 256) {
      throw new InputProblem(
        'directory-limit',
        'Limit .blackbox/discovery to 256 direct children.',
      );
    }
    // Older discovery skills kept each audit under <audit-id>/. Never
    // descend into it or let it hide a missing top-level inventory.
    if (file.isDirectory()) {
      directories++;
      continue;
    }
    if (!file.isFile()) {
      throw new InputProblem(
        'unsafe-file',
        'Use regular files without symlinks or special files in .blackbox/discovery.',
      );
    }
    if (!/\.json$/iu.test(file.name)) {
      continue;
    }
    const key = file.name.slice(0, -5);
    if (!file.name.endsWith('.json') || !safeKey(key)) {
      throw new InputProblem(
        'unsafe-name',
        'Use portable catalog identifiers followed by lowercase .json for inventory names.',
      );
    }
    files.add(key);
  }
  return { files, directories };
}

export async function inputs() {
  const stat = await lstat(rootFile).catch(() => null);
  if (stat && stat.isSymbolicLink()) {
    throw new InputProblem(
      'catalog-unreadable',
      'Use a regular blackbox.config.yaml without links.',
    );
  }
  const document = await readDocument(rootFile).catch((error: unknown) => {
    if (missing(error)) {
      throw new InputProblem('catalog-missing', 'Provide a project-root blackbox.config.yaml.');
    }
    throw new InputProblem(
      'catalog-unreadable',
      'Use a regular UTF-8 blackbox.config.yaml up to 1 MiB without links.',
    );
  });
  let config;
  try {
    config = parseCatalogYaml({ sourceText: document.text, sourceName: rootFile });
  } catch {
    throw new InputProblem(
      'catalog-invalid',
      'Run blackbox catalog validate and correct the root catalog.',
    );
  }
  const entries = config.catalog.entries;
  const keys = Object.keys(entries).sort();
  if (
    !keys.length ||
    keys.length > 64 ||
    keys.some((key) => entries[key].acquisition.files.length > 64)
  ) {
    throw new InputProblem(
      'catalog-limit',
      'Use 1–64 catalog entries and at most 64 Compose files per entry.',
    );
  }
  if (!keys.every(safeKey)) {
    throw new InputProblem(
      'unsafe-key',
      'Use portable catalog identifiers of at most 128 characters. Avoid device names and trailing dots.',
    );
  }
  const { files, directories } = await inventoryKeys();
  const names = new Set([...files, ...keys]);
  if (new Set([...names].map((name) => name.toLowerCase())).size !== names.size) {
    throw new InputProblem(
      'name-collision',
      'Match exact names and avoid identifiers or files that differ only by case.',
    );
  }
  return { keys, files, directories, digest: document.digest, entries };
}
