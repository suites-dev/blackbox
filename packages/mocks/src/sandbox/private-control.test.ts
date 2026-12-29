import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SandboxHandle, SandboxStartInput } from '@suites/blackbox-sandbox';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { hasMocks, startMockSandbox } from '../sandbox.js';
import { privateControl } from './private-control.js';

import { cli } from './private-peer.fixture.js';

let root: string;
const mode = (name: string) => writeFile(join(root, 'mode'), name);
const log = (name: string) => readFile(join(root, name), 'utf8');
const stop = vi.fn<SandboxHandle['stop']>().mockResolvedValue({
  kind: 'stopped',
  reason: 'completed',
  sandboxId: 'test',
  cleanup: 'complete',
});
function unexpected(): never {
  throw new Error('unexpected sandbox operation');
}
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'private-peer-')));
  await mkdir(join(root, '.blackbox/mocks/runtime'), { recursive: true });
  await writeFile(join(root, 'docker'), cli, { mode: 0o700 });
  for (const file of ['compose.yml', 'requests', 'execs']) {
    await writeFile(join(root, file), '');
  }
  await mode('ok');
  vi.stubEnv('PATH', root);
  vi.stubEnv('BLACKBOX_MOCK_TOKEN', 'ambient-canary');
  stop.mockClear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

async function start() {
  const input = {
    progress: { kind: 'silent' },
    sandbox: {
      sandboxId: 'test',
      projectDirectory: root,
      composeFiles: ['compose.yml'],
      recordDirectory: root,
      environment: {},
      serviceSelection: { kind: 'selected', services: ['api'] },
      endpoints: [],
      telemetry: { kind: 'disabled' },
      startupTimeoutMs: 5000,
      stopTimeoutMs: 5000,
    },
  } satisfies SandboxStartInput;
  const handle = await startMockSandbox(
    input,
    { ses: { participant: 'api', service: 'api', environment: 'SES_ENDPOINT' } },
    () =>
      Promise.resolve({
        projectName: 'bb-test',
        sandboxId: 'test',
        state: 'running',
        declaredEnvironment: {},
        containers: new Map(),
        endpoints: new Map(),
        telemetry: { kind: 'disabled' },
        getContainer: unexpected,
        inspectResources: unexpected,
        execute: unexpected,
        startContainerExecution: unexpected,
        inspectTelemetry: unexpected,
        stop,
      } satisfies SandboxHandle),
  );
  if (!hasMocks(handle)) {
    throw new Error('missing control');
  }
  return handle;
}

it('routes session-owned calls, configuration and reset privately, then disposes', async () => {
  const handle = await start();
  await handle.mocks.ses.post('/send').reply(200, { message: 'body-canary' });
  expect(await handle.mocks.ses.reset()).toEqual({ total: 0, omitted: 0, calls: [] });
  await handle.stop({ reason: 'completed' });
  await expect(handle.mocks.ses.calls()).rejects.toThrow('unavailable');
  expect((await log('requests')).trim().split('\n')).toEqual(
    ['calls', 'use', 'reset'].map((x) => 'http://127.0.0.1:9090/' + x),
  );
  expect(await log('execs')).toBe('xxx');
  expect(await readdir(join(root, '.blackbox/tmp'))).toEqual([]);
});

it.each(['duplicate', 'absent', 'wrong-session', 'wrong-name', 'exit', 'redirect', 'large'])(
  'fails closed on %s and cleans up without fallback or retry',
  async (name) => {
    await mode(name);
    const missing = ['duplicate', 'absent'].includes(name);
    await expect(start()).rejects.toThrow(
      missing
        ? /^Expected exactly one owned mock container$/u
        : /^HTTP mock ses calls is unavailable$/u,
    );
    expect(stop).toHaveBeenCalledExactlyOnceWith({ reason: 'failed' });
    expect(await log('execs')).toBe(missing ? '' : 'x');
    expect(await log('requests')).toBe(
      ['redirect', 'large'].includes(name) ? 'http://127.0.0.1:9090/calls\n' : '',
    );
    expect(await readdir(join(root, '.blackbox/tmp'))).toEqual([]);
  },
);

it('rejects malformed IDs, dangerous names and oversized input before any exec', async () => {
  const peer = { id: 'a'.repeat(64), name: 'ses', token: 'b'.repeat(64) };
  expect(() => privateControl({ ...peer, id: '--privileged' })).toThrow();
  expect(() => privateControl({ ...peer, name: '../foreign' })).toThrow();
  await expect(
    privateControl(peer)('use', 'x'.repeat(16641), new AbortController().signal),
  ).rejects.toThrow();
  expect(await log('execs')).toBe('');
});

async function expectPeerDeadline() {
  await vi.waitFor(
    async () => {
      expect(await log('peer-exit')).toMatch(/^\d+:/u);
    },
    { timeout: 8000 },
  );
  const [code, seconds] = (await log('peer-exit')).split(':').map(Number);
  expect(code).toBe(1);
  expect(seconds).toBeGreaterThanOrEqual(3.8);
  expect(seconds).toBeLessThan(6.5);
}

it('cancels the local CLI without retrying and bounds the independent peer', async () => {
  const handle = await start();
  vi.stubEnv('SSH_AUTH_SOCK', join(root, 'agent.sock'));
  await mode('remote-wait');
  const pending = expect(handle.mocks.ses.calls()).rejects.toThrow('unavailable');
  try {
    await vi.waitFor(
      async () => {
        expect((await log('requests')).trim().split('\n')).toHaveLength(2);
      },
      { timeout: 2500 },
    );
  } finally {
    await handle.stop({ reason: 'cancelled' });
    await pending;
  }
  expect(await readdir(root)).not.toContain('peer-exit');
  await expectPeerDeadline();
  expect(await log('execs')).toBe('xx');
}, 12000);

it('times out a stalled peer and fails acquisition', async () => {
  await mode('wait');
  await expect(start()).rejects.toThrow('HTTP mock ses calls is unavailable');
  expect(stop).toHaveBeenCalledExactlyOnceWith({ reason: 'failed' });
  expect(await log('execs')).toBe('x');
  await expectPeerDeadline();
}, 15000);

it.each(['lost', 'bad-ack'])(
  'quarantines a peer after %s mutation acknowledgment',
  async (name) => {
    const handle = await start();
    await mode(name);
    try {
      await expect(
        handle.mocks.ses.post('/send').reply(200, { message: 'body-canary' }),
      ).rejects.toThrow();
      expect(await log('accepted')).toBe('yes');
      await mode('ok');
      await expect(handle.mocks.ses.calls()).rejects.toThrow('unavailable');
      await expect(handle.mocks.ses.reset()).rejects.toThrow('unavailable');
      expect(await log('execs')).toBe('xx');
    } finally {
      await handle.stop({ reason: 'failed' });
    }
  },
);

it('blocks observations during an unresolved reset and after cancellation', async () => {
  const handle = await start();
  await mode('wait');
  const pending = expect(handle.mocks.ses.reset()).rejects.toThrow('unavailable');
  try {
    await vi.waitFor(async () => {
      expect(await log('requests')).toContain('/reset');
    });
    await mode('ok');
    await expect(handle.mocks.ses.calls()).rejects.toThrow('unavailable');
  } finally {
    await handle.stop({ reason: 'cancelled' });
    await pending;
  }
  await expect(handle.mocks.ses.calls()).rejects.toThrow('unavailable');
  expect(await log('execs')).toBe('xx');
});

it('discards a read that completes after an acknowledged reset', async () => {
  const handle = await start();
  await mode('hold-read');
  const read = expect(handle.mocks.ses.calls()).rejects.toThrow('unavailable');
  try {
    await vi.waitFor(
      async () => {
        expect((await log('requests')).trim().split('\n')).toHaveLength(2);
      },
      { timeout: 2000 },
    );
    await mode('ok');
    expect(await handle.mocks.ses.reset()).toEqual({ total: 0, omitted: 0, calls: [] });
    await writeFile(join(root, 'release'), '');
    await read;
    expect(await handle.mocks.ses.calls()).toEqual({ total: 0, omitted: 0, calls: [] });
    expect(await log('execs')).toBe('xxxx');
  } finally {
    await handle.stop({ reason: 'completed' });
  }
});

it('rejects later reads after a malformed reset receipt', async () => {
  const handle = await start();
  try {
    await mode('invalid-reset');
    await expect(handle.mocks.ses.reset()).rejects.toThrow('unavailable');
    await mode('ok');
    await expect(handle.mocks.ses.calls()).rejects.toThrow('unavailable');
    expect(await log('execs')).toBe('xx');
  } finally {
    await handle.stop({ reason: 'failed' });
  }
});

it('pins the original ID when a peer disappears', async () => {
  const handle = await start();
  await mode('replaced');
  await expect(handle.mocks.ses.calls()).rejects.toThrow('unavailable');
  expect(await log('execs')).toBe('x' + 'a'.repeat(64));
  await handle.stop({ reason: 'failed' });
});

it('continues to use loopback HTTP on non-internal networks and rejects wildcard publication', async () => {
  const fetch = vi.fn(() => Promise.resolve(Response.json({ total: 0, omitted: 0, calls: [] })));
  vi.stubGlobal('fetch', fetch);
  await mode('public');
  const handle = await start();
  expect(fetch).toHaveBeenCalledWith(
    'http://127.0.0.1:11999/calls',
    expect.objectContaining({ method: 'GET', redirect: 'error' }),
  );
  await handle.stop({ reason: 'completed' });
  await mode('wide');
  await expect(start()).rejects.toThrow('loopback-only');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await log('execs')).toBe('');
});
