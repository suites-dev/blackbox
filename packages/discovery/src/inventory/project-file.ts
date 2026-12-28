import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

import { INFRASTRUCTURE_INVENTORY_MAX_BYTES } from './index.js';

export async function projectFile(name: string, projectDirectory = process.cwd()): Promise<string> {
  if (!name || isAbsolute(name) || name.includes('\\') || name.split('/').includes('..')) {
    throw new Error('Expected a project-relative file');
  }
  const root = await realpath(projectDirectory);
  const path = resolve(root, name);
  if ((await realpath(path)) !== path || !(await lstat(path)).isFile()) {
    throw new Error('Expected a regular project file');
  }
  return path;
}

export async function readDocument(name: string, projectDirectory = process.cwd()) {
  const path = await projectFile(name, projectDirectory);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const limit = INFRASTRUCTURE_INVENTORY_MAX_BYTES;
    const data = Buffer.alloc(limit + 1);
    let size = 0;
    while (size <= limit) {
      const { bytesRead } = await file.read(data, size, data.length - size);
      if (bytesRead === 0) {
        const bytes = data.subarray(0, size);
        return {
          text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
          digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        };
      }
      size += bytesRead;
    }
    throw new Error('Document exceeds the size limit');
  } finally {
    await file.close();
  }
}
