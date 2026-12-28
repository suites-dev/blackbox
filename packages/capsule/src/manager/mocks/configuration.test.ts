import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { httpMock } from '@suites/blackbox-mocks';
import { expect, it, vi } from 'vitest';

import { managerRequest } from '../../ipc/client.js';
import { readCapsuleRecord } from '../../records.js';
import { requestFixture } from '../testing/request.fixture.js';

it('samples before each configuration, records successes only and retains no rule payload', async () => {
  const fixture = await requestFixture(() => Promise.resolve());
  const { socketPath, sessionId, projectDirectory } = fixture;
  const first = httpMock('payment')
    .post('/pay')
    .json({ secret: 'secret-input' })
    .reply(201, { id: 'secret-response' });
  const second = httpMock('payment').post('/pay').reply(402, { id: 'secret-decline' });
  const use = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error('unavailable'));
  const call = { sequence: 1, method: 'POST', path: '/pay', matched: true, status: 201 };
  const calls = () =>
    Promise.resolve(
      use.mock.calls.length < 2
        ? { total: 0, omitted: 0, calls: [] }
        : { total: 1, omitted: 0, calls: [call] },
    );
  Object.assign(fixture.manager.sandbox, {
    mockNames: ['payment'],
    mocks: { use, payment: { calls } },
  });
  const configure = (definition: string) =>
    managerRequest({
      socketPath,
      request: {
        kind: 'mock-request',
        requestId: 'configure-' + definition,
        sessionId,
        operation: 'use',
        dependency: 'payment',
        definition,
      },
    });
  try {
    const path = join(projectDirectory, '.blackbox', 'mocks');
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, 'payment.ts'),
      'export const approved = ' +
        JSON.stringify(first) +
        ';\nexport const declined = ' +
        JSON.stringify(second) +
        ';\n',
    );
    expect((await configure('approved')).kind).toBe('manager-error-response');
    expect((await readCapsuleRecord(fixture)).mocks).toBeUndefined();
    expect((await configure('approved')).kind).toBe('mock-response');
    expect((await configure('declined')).kind).toBe('mock-response');
    expect(use).toHaveBeenLastCalledWith(second);
    const record = await readCapsuleRecord(fixture);
    expect(record.mocks).toEqual({
      omittedDependencies: 0,
      dependencies: [
        {
          dependency: 'payment',
          total: 1,
          sinceReset: 1,
          omittedCalls: 0,
          omittedEvents: 0,
          events: [
            { kind: 'configured', definition: 'approved' },
            { kind: 'interaction', ...call },
            { kind: 'configured', definition: 'declined' },
          ],
        },
      ],
    });
    expect(JSON.stringify(record)).not.toContain('secret-');
  } finally {
    await fixture.close();
  }
});
