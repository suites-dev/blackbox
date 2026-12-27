import { expect } from '@playwright/test';
import { createMocks, httpMock, type MockCall, type Mocks } from '@suites/blackbox-mocks';

import { createBlackboxSystemTest } from '../../fixtures.js';
import { attemptMocks } from '../../runtime/mocks/attempt.js';
import { startRespondingAttempt, record } from '../system-sandbox/runtime.fixture.js';

const test = createBlackboxSystemTest({
  async start(input) {
    const attempt = await startRespondingAttempt(input);
    if (attempt.sandbox.catalogEntry.id === 'unbound') {
      return attempt;
    }
    // A controlled journal isolates the Playwright lifecycle from Docker and the mock server.
    const client = createMocks({ stripe: { origin: 'http://127.0.0.1:1', token: 'b'.repeat(32) } });
    const calls: MockCall[] = [];
    let stopped = false;
    function read() {
      if (stopped) {
        throw new Error('journal closed');
      }
      return Promise.resolve({ total: calls.length, omitted: 0, calls: [...calls] });
    }
    const stripe = {
      ...client.stripe,
      calls: read,
      reset() {
        const journal = read();
        calls.length = 0;
        return journal;
      },
      use() {
        calls.push({
          sequence: calls.length + 1,
          method: 'POST',
          path: '/private-value',
          status: 422,
          matched: true,
        });
        calls.push({
          sequence: calls.length + 1,
          method: 'GET',
          path: '[unmatched]',
          status: 503,
          matched: false,
        });
        return Promise.resolve();
      },
    };
    const mocks: Mocks = Object.assign(Object.fromEntries([['stripe', stripe]]), {
      use: client.use.bind(client),
      dispose: client.dispose.bind(client),
    });
    return {
      ...attempt,
      mocks: attemptMocks(mocks),
      async stop(reason) {
        stopped = true;
        client.dispose();
        await attempt.stop(reason);
      },
    };
  },
});

test.system.sandbox('billing', { environment: { API_TOKEN: 'private-value' } }, (suite) => {
  suite.test('isolated journal per retry', async ({ mocks, sandbox }, info) => {
    expect((await mocks.stripe.calls()).total).toBe(0);
    record({ kind: 'mock-body', executionId: sandbox.executionId, retry: info.retry });
    await mocks.stripe.use(httpMock('stripe').post('/charges').reply(201, {}));
    if (info.retry === 0) {
      await mocks.stripe.reset();
      throw new Error('intentional retry after reset');
    }
  });
});

test.system.sandbox('unbound', (suite) => {
  suite.describe.configure({ retries: 0 });
  suite.test('requires an explicit mock binding', ({ mocks }) => {
    record({ kind: 'unbound-body', names: Object.keys(mocks) });
  });
});
