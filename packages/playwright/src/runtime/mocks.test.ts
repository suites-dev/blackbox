import { createMocks, type MockJournal, type Mocks } from '@suites/blackbox-mocks';
import { afterEach, expect, it, vi } from 'vitest';

import { attemptMocks } from './mocks.js';

function attempts(read: () => Promise<MockJournal>, count = 1) {
  // Exercise the real client surface, replacing only journal reads and resets.
  const client = createMocks({ stripe: { origin: 'http://127.0.0.1:1', token: 'a'.repeat(32) } });
  const entries = Array.from(
    { length: count },
    (_, i) => [`peer${i}`, { ...client.stripe, calls: read, reset: read }] as const,
  );
  const mocks: Mocks = Object.assign(Object.fromEntries(entries), {
    use: client.use.bind(client),
    dispose: client.dispose.bind(client),
  });
  return attemptMocks(mocks);
}

function sample() {
  const calls = Array.from({ length: 64 }, (_, index) => ({
    sequence: index + 3,
    method: 'POST',
    path: '/v1/payments',
    matched: false,
    status: 422,
    body: 'private',
    headers: { authorization: 'private' },
  }));
  return { calls, total: 66, omitted: 2 };
}

afterEach(() => vi.useRealTimers());

it('keeps bounded copies across resets and exposes every omitted call and dependency', async () => {
  const attempt = attempts(() => Promise.resolve(sample()), 17);
  for (let i = 0; i < 5; i++) {
    const beforeReset = await attempt.fixture.peer0.reset();
    expect(beforeReset.total).toBe(66);
    Object.assign(beforeReset.calls[63], { path: '/tampered' });
  }
  const snapshot = await attempt.capture();
  expect(snapshot.omittedDependencies).toBe(1);
  expect(snapshot.dependencies).toHaveLength(16);
  const peer = snapshot.dependencies[0];
  expect(peer.omittedResets).toBe(1);
  expect(peer.beforeReset).toHaveLength(4);
  for (const cut of [...peer.beforeReset, peer.final]) {
    expect(cut).toMatchObject({ state: 'captured', total: 66, omitted: 34 });
    if (cut.state === 'captured') {
      expect(cut.calls).toHaveLength(32);
      expect(cut.calls.at(-1)).toEqual({
        sequence: 66,
        method: 'POST',
        path: '/v1/payments',
        matched: false,
        status: 422,
      });
    }
  }
  expect(JSON.stringify(snapshot)).not.toContain('private');
});

it('records lost reset receipts and failed reads without exposing diagnostics or claiming no calls', async () => {
  const attempt = attempts(() => Promise.reject(new Error('private diagnostic')));
  await expect(attempt.fixture.peer0.reset()).rejects.toThrow('private diagnostic');
  const evidence = await attempt.capture();
  expect(evidence.dependencies).toEqual([
    {
      name: 'peer0',
      beforeReset: [],
      omittedResets: 0,
      uncertainResets: 1,
      final: { state: 'unavailable' },
    },
  ]);
});

it('bounds the entire parallel read so an unresponsive mock cannot prevent cleanup', async () => {
  vi.useFakeTimers();
  const attempt = attempts(() => new Promise(() => undefined), 2);
  const capture = attempt.capture();
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await capture).dependencies.map(({ final }) => final)).toEqual([
    { state: 'unavailable' },
    { state: 'unavailable' },
  ]);
  expect(vi.getTimerCount()).toBe(0);
});
