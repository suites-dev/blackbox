import { expect, it } from 'vitest';

import { managerRequest } from '../../ipc/client.js';
import { requestFixture } from '../testing/request.fixture.js';

it('never controls an unbound dependency or a different session on the manager socket', async () => {
  const fixture = await requestFixture(() => Promise.resolve());
  try {
    const request = {
      kind: 'mock-request',
      requestId: 'exact',
      sessionId: fixture.sessionId,
      operation: 'list',
      dependency: null,
      definition: null,
    } as const;
    const send = (input: Parameters<typeof managerRequest>[0]['request']) =>
      managerRequest({ socketPath: fixture.socketPath, request: input });
    await expect(send(request)).resolves.toMatchObject({
      kind: 'mock-response',
      result: { dependencies: [] },
    });
    await expect(
      send({ ...request, operation: 'reset', dependency: 'payment' }),
    ).resolves.toMatchObject({
      kind: 'manager-error-response',
      error: { message: expect.stringContaining('BLOCKED: payment') },
    });
    await expect(send({ ...request, sessionId: 'other-running-system' })).resolves.toMatchObject({
      kind: 'manager-error-response',
      error: { message: expect.stringContaining('exact running Capsule') },
    });
  } finally {
    await fixture.close();
  }
});
