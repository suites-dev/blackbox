import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { writeOverlay } from './overlay.js';

it('stores unique private mock overlays in runtime storage and refuses links out', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bb-overlay-')));
  try {
    const state = join(root, '.blackbox');
    const tmp = join(state, 'tmp');
    const other = join(root, 'other');
    await mkdir(state);
    await mkdir(other);
    await symlink(other, tmp);
    await expect(writeOverlay(root, {})).rejects.toThrow(/unsafe mock overlay/u);
    expect(await readdir(other)).toEqual([]);
    await rm(tmp);
    const first = await writeOverlay(root, { value: 1 });
    const second = await writeOverlay(root, { value: 2 });
    expect(first.path).not.toBe(second.path);
    expect(first.path).toBe(join(root, first.file));
    expect(first.file).toMatch(/^\.blackbox\/tmp\/mock-[a-f0-9]{24}\.json$/u);
    expect((await stat(first.path)).mode & 0o777).toBe(0o600);
    expect(await readFile(first.path, 'utf8')).toBe('{"value":1}');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
