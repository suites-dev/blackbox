import { expect, it, vi } from 'vitest';

import { managerRequest } from '../../ipc/client.js';
import { readCapsuleRecord } from '../../records.js';
import { requestFixture } from '../testing/request.fixture.js';

const payment = { sequence: 1, method: 'POST', path: '/pay', matched: true, status: 201 };

it('persists the pre-reset journal before acknowledging reset, then samples again before down', async () => {
  const order: string[] = [];
  const fixture = await requestFixture(() => {
    order.push('stop');
    return Promise.resolve();
  });
  const reset = () => {
    order.push('reset');
    return Promise.resolve({ total: 1, omitted: 0, calls: [payment] });
  };
  const calls = () => {
    order.push('sample');
    return Promise.resolve({
      total: 1,
      omitted: 0,
      calls: [{ ...payment, path: '[unmatched]', status: 503, matched: false }],
    });
  };
  Object.assign(fixture.manager.sandbox, {
    mockNames: ['payment'],
    mocks: { payment: { reset, calls } },
  });
  const { socketPath, sessionId } = fixture;
  try {
    await managerRequest({
      socketPath,
      request: {
        kind: 'mock-request',
        requestId: 'reset',
        sessionId,
        operation: 'reset',
        dependency: 'payment',
        definition: null,
      },
    });
    const events = [{ kind: 'interaction', ...payment }, { kind: 'reset' }];
    expect((await readCapsuleRecord(fixture)).mocks).toMatchObject({
      omittedDependencies: 0,
      dependencies: [{ total: 1, sinceReset: 0, events }],
    });
    await managerRequest({
      socketPath,
      request: { kind: 'stop-request', requestId: 'stop', reason: 'completed' },
    });
    expect(order).toEqual(['reset', 'sample', 'stop']);
    expect(await readCapsuleRecord(fixture)).toMatchObject({
      state: 'stopped',
      cleanup: { kind: 'complete' },
      mocks: {
        omittedDependencies: 0,
        dependencies: [
          {
            total: 2,
            sinceReset: 1,
            events: [
              ...events,
              {
                kind: 'interaction',
                sequence: 1,
                matched: false,
                path: '[unmatched]',
                status: 503,
              },
            ],
          },
        ],
      },
    });
  } finally {
    await fixture.close();
  }
});

it('records an unavailable journal without exposing errors or preventing cleanup', async () => {
  const stop = vi.fn(() => Promise.resolve());
  const fixture = await requestFixture(stop);
  const calls = () => Promise.reject(new Error('secret-provider-token'));
  Object.assign(fixture.manager.sandbox, { mockNames: ['payment'], mocks: { payment: { calls } } });
  try {
    await managerRequest({
      socketPath: fixture.socketPath,
      request: { kind: 'stop-request', requestId: 'stop', reason: 'cancelled' },
    });
    expect(stop).toHaveBeenCalledOnce();
    const record = await readCapsuleRecord(fixture);
    expect(record).toMatchObject({
      state: 'stopped',
      mocks: {
        omittedDependencies: 0,
        dependencies: [{ total: 0, events: [{ kind: 'unavailable' }] }],
      },
    });
    expect(JSON.stringify(record)).not.toContain('secret-provider-token');
  } finally {
    await fixture.close();
  }
});

it('limits sampling and retained data by dependency while making omissions visible', async () => {
  const fixture = await requestFixture(() => Promise.resolve());
  const mockNames = Array.from({ length: 10 }, (_, index) => 'service-' + String(index));
  const calls = vi.fn(() => Promise.resolve({ total: 0, omitted: 0, calls: [] }));
  const mocks = Object.fromEntries(mockNames.map((name) => [name, { calls }]));
  Object.assign(fixture.manager.sandbox, { mockNames, mocks });
  try {
    await managerRequest({
      socketPath: fixture.socketPath,
      request: { kind: 'stop-request', requestId: 'stop', reason: 'completed' },
    });
    const record = await readCapsuleRecord(fixture);
    expect(calls).toHaveBeenCalledTimes(8);
    expect(record).toMatchObject({
      state: 'stopped',
      mocks: {
        omittedDependencies: 2,
        dependencies: mockNames
          .slice(0, 8)
          .map((dependency) => ({ dependency, total: 0, events: [] })),
      },
    });
  } finally {
    await fixture.close();
  }
});

it('samples a running Capsule after execution without requiring a calls or down command', async () => {
  const fixture = await requestFixture(() => Promise.resolve());
  const calls = () => Promise.resolve({ total: 1, omitted: 0, calls: [payment] });
  Object.assign(fixture.manager.sandbox, { mockNames: ['payment'], mocks: { payment: { calls } } });
  try {
    const response = await managerRequest({
      socketPath: fixture.socketPath,
      request: {
        kind: 'exec-request',
        requestId: 'host-sample',
        name: { kind: 'omitted' },
        purpose: 'stimulus',
        target: { kind: 'host', argv: [process.execPath, '--version'] },
      },
    });
    expect(response).toMatchObject({
      kind: 'exec-response',
      outcome: { kind: 'exited', exitCode: 0 },
    });
    expect(await readCapsuleRecord(fixture)).toMatchObject({
      state: 'running',
      mocks: {
        dependencies: [
          { dependency: 'payment', total: 1, events: [{ kind: 'interaction', ...payment }] },
        ],
      },
    });
  } finally {
    await fixture.close();
  }
});
