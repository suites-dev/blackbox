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

it('rejects unsafe destinations, reserved probes and non-data payloads before serialization', () => {
  const peer = httpMock('ship');
  expect(() => httpMock('../ship')).toThrow();
  for (const path of ['http://localhost/', '/a/../b', '/path?secret', '//host/path']) {
    expect(() => peer.get(path)).toThrow();
  }
  expect(() => peer.get('/health').reply(200, {})).toThrow();
  const definition = peer.patch('/labels').reply(200, {});
  const response = (body: unknown) =>
    validateMock({ ...definition, response: { ...definition.response, body } });
  for (const value of [NaN, undefined, () => 1, new Date(), 'x'.repeat(16384), new Proxy({}, {})]) {
    expect(() => response(value)).toThrow();
  }
  let called = false;
  const accessor = Object.defineProperty({}, 'field', {
    enumerable: true,
    get() {
      called = true;
      return 'x';
    },
  });
  expect(() => response(accessor)).toThrow();
  expect(called).toBe(false);
  expect(() => peer.post('/labels').reply(302, {})).toThrow();
  expect(() => peer.post('/labels').reply(200, {}, { 'set-cookie': 'test' })).toThrow();
  expect(() => peer.post('/labels').reply(200, {}, { 'x-flag': 'value\r\ninjected' })).toThrow();
});
