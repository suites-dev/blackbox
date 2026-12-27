import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createMocks, loadMocks } from '@suites/blackbox-mocks';

const root = fileURLToPath(new URL('../../', import.meta.url));
const docker = (args, env = process.env) =>
  execFileSync('docker', args, { env, encoding: 'utf8', timeout: 180_000 }).trim();

async function start(t, image) {
  const token = randomBytes(24).toString('hex');
  const id = docker(
    [
      'run',
      '--detach',
      '--publish',
      '127.0.0.1::8080',
      '--publish',
      '127.0.0.1::9090',
      '--env',
      'BLACKBOX_MOCK_NAME=payment',
      '--env',
      'BLACKBOX_MOCK_TOKEN',
      image,
    ],
    { ...process.env, BLACKBOX_MOCK_TOKEN: token },
  );
  t.after(() => {
    docker(['rm', '--force', id]);
    assert.equal(docker(['ps', '--all', '--quiet', '--filter', 'id=' + id]), '');
  });
  const port = (value) => {
    const address = docker(['port', id, value]);
    assert.match(address, /^127\.0\.0\.1:\d+$/u);
    return 'http://' + address;
  };
  const data = port('8080');
  const origin = port('9090');
  const mocks = createMocks({ payment: { origin, token } });
  for (let attempt = 0; attempt < 30; attempt++) {
    if (docker(['inspect', '--format', '{{.State.Health.Status}}', id]) === 'healthy') {
      assert.equal((await fetch(data + '/health')).status, 200);
      return { mocks, origin, data, token };
    }
    await wait(500);
  }
  assert.fail('Mock peer did not become healthy');
}

test('installed project skill, shared definition and two independent Docker peers', async (t) => {
  const store = join(root, '.blackbox', 'tmp');
  await mkdir(store, { recursive: true });
  const cwd = await mkdtemp(join(store, 'mocks-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [join(root, 'packages/cli/bin/run.js'), ...args, '--json'], {
        cwd,
        encoding: 'utf8',
        timeout: 15000,
      }),
    );
  cli('skills', 'install', 'mocks', '--codex', '--yes');
  assert.match(await readFile(join(cwd, '.agents/skills/mocks/SKILL.md'), 'utf8'), /name: mocks/u);
  assert.equal(cli('mocks', 'install').status, 'installed');
  assert.equal(cli('mocks', 'install').status, 'unchanged');
  const directory = join(cwd, '.blackbox/mocks');
  await writeFile(
    join(directory, 'payment.ts'),
    [
      "import { httpMock } from '@suites/blackbox-mocks';",
      "export const declined = httpMock('payment').post('/buy').form({ amount: '100' }).reply(402, { declined: true }, { 'x-reason': 'limit' });",
    ].join('\n'),
  );
  assert.deepEqual(cli('mocks', 'list', 'payment'), { dependency: 'payment', names: ['declined'] });
  const { declined } = await loadMocks({ projectDirectory: cwd, dependency: 'payment' });
  const image = 'blackbox-mocks-test-' + randomUUID();
  docker(['build', '--quiet', '--tag', image, join(directory, 'runtime')]);
  // Register image cleanup after the inner test has removed its two containers.
  t.after(() => docker(['image', 'rm', image]));
  await t.test('deny unmatched traffic, authenticate, bound and clear receipts', async (inner) => {
    const a = await start(inner, image);
    const b = await start(inner, image);
    const { payment } = a.mocks;
    const post = (peer, amount) =>
      fetch(peer.data + '/buy?private-canary', {
        method: 'POST',
        body: new URLSearchParams({ amount, other: 'private-canary' }),
      });
    assert.equal((await fetch(a.origin + '/calls')).status, 403);
    assert.equal(
      (await fetch(a.origin + '/calls', { headers: { authorization: 'Bearer ' + b.token } }))
        .status,
      403,
    );
    const headers = { authorization: 'Bearer ' + a.token, 'content-type': 'application/json' };
    assert.equal(
      (await fetch(a.origin + '/calls', { headers: { ...headers, origin: 'null' } })).status,
      403,
    );
    const use = (body) => fetch(a.origin + '/use', { headers, method: 'POST', body });
    assert.equal((await use('x'.repeat(16385))).status, 413);
    assert.equal((await use(JSON.stringify({ ...declined, dependency: 'other' }))).status, 400);
    assert.equal(
      (await use(JSON.stringify({ ...declined, forward: 'http://invalid.example' }))).status,
      400,
    );
    await a.mocks.use(declined);
    const response = await post(a, '100');
    assert.equal(response.status, 402);
    assert.equal(response.headers.get('x-reason'), 'limit');
    assert.deepEqual(await response.json(), { declined: true });
    assert.equal((await post(a, '101')).status, 503);
    assert.equal((await post(b, '100')).status, 503);
    assert.equal((await fetch(a.data + '/private-canary')).status, 503);
    await payment.post('/buy').json({ amount: 100 }).reply(201, { ok: true });
    assert.equal((await post(a, '100')).status, 503);
    assert.equal(
      (await fetch(a.data + '/buy', { method: 'POST', body: '{"amount":100}' })).status,
      201,
    );
    const before = await payment.calls();
    assert.deepEqual(
      before.calls.map((x) => x.status),
      [402, 503, 503, 503, 201],
    );
    assert.deepEqual(before.calls[0], {
      sequence: 1,
      method: 'POST',
      path: '/buy',
      status: 402,
      matched: true,
    });
    assert.deepEqual(before.calls[2], {
      sequence: 3,
      method: 'GET',
      path: '[unmatched]',
      status: 503,
      matched: false,
    });
    assert.equal(
      JSON.stringify(await (await fetch(a.origin + '/calls', { headers })).json()),
      JSON.stringify(before),
    );
    for (let i = 0; i < 62; i++) assert.equal((await fetch(a.data + '/other')).status, 503);
    const journal = await payment.reset();
    assert.equal(journal.total, 67);
    assert.equal(journal.omitted, 3);
    assert.equal(journal.calls.length, 64);
    assert.equal(journal.calls[0].sequence, 4);
    assert.deepEqual(await payment.calls(), { total: 0, omitted: 0, calls: [] });
    assert.equal(
      (await fetch(a.data + '/buy', { method: 'POST', body: '{"amount":100}' })).status,
      503,
    );
    assert.equal((await b.mocks.payment.calls()).total, 1);
    // Hold the body open until the server has accepted the request and reset
    // has handed out the previous journal. Completion belongs to the next one.
    await payment.post('/slow').reply(202, { ok: true });
    const upload = request(a.data + '/slow', {
      method: 'POST',
      headers: { expect: '100-continue', 'content-length': '2' },
      signal: AbortSignal.timeout(10_000),
    });
    try {
      await once(upload, 'continue');
      upload.write('{');
      const previous = await payment.reset();
      assert.equal(previous.total, 1);
      const response = once(upload, 'response');
      upload.end('}');
      const [result] = await response;
      result.resume();
      assert.equal(result.statusCode, 202);
      assert.deepEqual(await payment.calls(), {
        total: 1,
        omitted: 0,
        calls: [{ sequence: 1, method: 'POST', path: '/slow', status: 202, matched: true }],
      });
    } finally {
      upload.destroy();
    }
    a.mocks.dispose();
    await assert.rejects(payment.calls(), /unavailable/u);
    b.mocks.dispose();
  });
});
