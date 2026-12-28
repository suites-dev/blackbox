import { expect, test } from '@suites/blackbox-playwright';

import { approved } from '../../.blackbox/mocks/payment.js';
import { blackboxEnvironment, expectJson } from '../playwright/support.js';

const data = { paymentMethodId: 'pm_labs', userId: 'alice' };
const empty = { total: 0, omitted: 0, calls: [] };
const intent = {
  total: 1,
  omitted: 0,
  calls: [{ sequence: 1, method: 'POST', path: '/v1/payment_intents', status: 201, matched: true }],
};

test.system.sandbox('subscription-http-mock', { environment: blackboxEnvironment }, (suite) => {
  suite.test(
    'uses a named payment response once before reset',
    async ({ mocks, request, step }) => {
      expect(await mocks.payment.calls()).toEqual(empty);
      await mocks.use(approved);
      const response = await step.stimulus('Subscribe Alice', ({ headers }) =>
        request.post('/subscriptions', { headers, data }),
      );
      expect(await expectJson(response, 201)).toMatchObject({ paymentIntentId: 'pi_labs_42' });
      expect(await mocks.payment.calls()).toEqual(intent);
      expect(await mocks.payment.reset()).toEqual(intent);
      const duplicate = await step.stimulus('Retry the subscription', ({ headers }) =>
        request.post('/subscriptions', { headers, data }),
      );
      expect(duplicate.status()).toBe(409);
      expect(await mocks.payment.calls()).toEqual(empty);
    },
  );

  suite.test('uses an independent inline payment response', async ({ mocks, request, step }) => {
    expect(await mocks.payment.calls()).toEqual(empty);
    await mocks.payment.post('/v1/payment_intents').json(data).reply(201, { id: 'pi_inline' });
    const response = await step.stimulus('Subscribe Alice', ({ headers }) =>
      request.post('/subscriptions', { headers, data }),
    );
    expect(await expectJson(response, 201)).toMatchObject({ paymentIntentId: 'pi_inline' });
    expect(await mocks.payment.calls()).toEqual(intent);
  });
});
