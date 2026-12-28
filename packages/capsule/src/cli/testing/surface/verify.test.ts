import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { capsule, onlyDocument } from './run-cli.fixture.js';

void test('capsule verify rejects incomplete flags and escaping paths without side effects or input reflection', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'bb-verify-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const args = ['verify', '--json', '--entry', 'canary', '--inventory', 'missing.json'];
  const invalid = await capsule(directory, ...args);
  assert.equal(invalid.status, 1);
  assert.equal(onlyDocument(invalid).verdict, 'invalid');
  const blocked = await capsule(directory, ...args, '--requirements', '../canary');
  assert.equal(blocked.status, 2);
  assert.deepEqual(onlyDocument(blocked), {
    kind: 'environment-verification',
    verdict: 'blocked',
    sessionId: null,
    artifacts: null,
    diagnostics: ['requirements-unavailable'],
  });
  assert.doesNotMatch(invalid.stdout + invalid.stderr + blocked.stdout + blocked.stderr, /canary/u);
  assert.deepEqual(await readdir(directory), []);
});
