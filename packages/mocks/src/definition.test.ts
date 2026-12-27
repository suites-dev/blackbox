import { expect, it } from 'vitest';
import { httpMock, validateMock } from './definition.js';

it('retains exact form matching and a fixed reply as data', () => {
  const result = httpMock('stripe')
    .post('/v1/payments')
    .form({ amount: '2500' })
    .reply(402, { reason: 'declined' });
  expect(result).toEqual({
    dependency: 'stripe',
    method: 'POST',
    path: '/v1/payments',
    match: { kind: 'form', value: { amount: '2500' } },
    response: { status: 402, headers: {}, body: { reason: 'declined' } },
  });
  expect(() => validateMock({ ...result, forward: 'https://invalid.example' })).toThrow();
});
