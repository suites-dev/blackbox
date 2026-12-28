import { httpMock } from '@suites/blackbox-mocks';

export const declined = httpMock('payment')
  .post('/v1/payment_intents')
  .json({ userId: 'bob', paymentMethodId: 'pm_declined' })
  .reply(402, { error: 'declined' });

export const approved = httpMock('payment')
  .post('/v1/payment_intents')
  .json({ userId: 'alice', paymentMethodId: 'pm_labs' })
  .reply(201, { id: 'pi_labs_42', status: 'succeeded' });
