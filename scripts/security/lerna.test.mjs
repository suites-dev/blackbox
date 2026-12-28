import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const fromLerna = createRequire(require.resolve('lerna'));
const pacote = fromLerna('pacote');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'blackbox-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('Lerna disables scaffolding before writes and still loads the release commands', async (t) => {
  const cwd = await fixture(t);
  for (const name of ['list', 'version', 'publish', 'create']) {
    const command = await import(`lerna/commands/${name}`);
    assert.equal(typeof command.factory, 'function');
  }
  for (const name of ['init-package-json', 'promzard']) {
    assert.throws(() => fromLerna.resolve(name), { code: 'MODULE_NOT_FOUND' });
  }
  const run = spawnSync(
    process.execPath,
    [require.resolve('lerna/cli'), 'create', 'example', '--yes'],
    {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
    },
  );
  assert.equal(run.status, 1);
  assert.match(run.stderr, /EDISABLED lerna create is disabled in this workspace/);
  assert.deepEqual(await readdir(cwd), []);
});

test('Lerna and pacote pack only the selected files and round-trip them through tar', async (t) => {
  const root = await fixture(t);
  const source = join(root, 'source');
  await mkdir(source);
  const manifest = { name: '@fixture/sample', version: '1.2.3', files: ['index.js'] };
  await writeFile(join(source, 'package.json'), JSON.stringify(manifest));
  await writeFile(join(source, 'index.js'), 'export const value = 42;');
  await writeFile(join(source, 'excluded.txt'), 'private');
  // The same pinned Lerna bundle used by the publish command, without publishing.
  const { packDirectory } = fromLerna('./chunk-X5YAJACA.js');
  const packed = await packDirectory(manifest, source, {});
  t.after(async () => {
    await unlink(packed.tarFilePath);
    await rmdir(dirname(packed.tarFilePath));
  });
  const files = ['index.js', 'package.json'];
  assert.deepEqual(packed.files.map((f) => f.path).sort(), files);
  const options = { offline: true, ignoreScripts: true, cache: join(root, 'cache') };
  const archive = join(root, 'pacote.tgz');
  await pacote.tarball.file(source, archive, {
    ...options,
    Arborist: fromLerna('@npmcli/arborist'),
  });
  for (const path of [packed.tarFilePath, archive]) {
    const dest = await mkdtemp(join(root, 'unpacked-'));
    const integrity =
      'sha512-' +
      createHash('sha512')
        .update(await readFile(path))
        .digest('base64');
    const extracted = await pacote.extract(path, dest, { ...options, integrity });
    assert.equal(extracted.integrity, integrity);
    assert.deepEqual((await readdir(dest)).sort(), files);
    assert.equal(await readFile(join(dest, 'index.js'), 'utf8'), 'export const value = 42;');
  }
});

test('pacote rejects an integrity mismatch even after tar has reached the end marker', async (t) => {
  const root = await fixture(t);
  const archive = join(root, 'fixture.tar');
  await writeFile(join(root, 'package.json'), '{"name":"fixture","version":"1.0.0"}');
  const options = { offline: true, ignoreScripts: true, cache: join(root, 'cache') };
  const bytes = await pacote.tarball(root, { ...options, Arborist: fromLerna('@npmcli/arborist') });
  const contents = Buffer.concat([gunzipSync(bytes), Buffer.alloc(512 * 1024)]);
  const integrity = 'sha512-' + createHash('sha512').update(contents).digest('base64');
  contents[contents.length - 1] = 1;
  await writeFile(archive, contents);
  await assert.rejects(pacote.extract(archive, join(root, 'dest'), { ...options, integrity }), {
    code: 'EINTEGRITY',
  });
});
