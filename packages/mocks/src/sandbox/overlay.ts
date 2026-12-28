import { randomBytes } from 'node:crypto';
import { mkdir, open, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';

// The mock runtime must already have been installed. Keep the control token
// outside the build context and the source fingerprint, including nested projects.
export async function writeOverlay(projectDirectory: string, overlay: object) {
  const project = await realpath(projectDirectory);
  const root = join(project, '.blackbox');
  if ((await realpath(root)) !== root) {
    throw new Error('BLOCKED: unsafe mock runtime directory');
  }
  const directory = join(root, 'tmp');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await realpath(directory)) !== directory) {
    throw new Error('BLOCKED: unsafe mock overlay directory');
  }
  const file = join('.blackbox', 'tmp', 'mock-' + randomBytes(12).toString('hex') + '.json');
  const path = join(project, file);
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(overlay));
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await handle.close();
  }
  return { file, path };
}
