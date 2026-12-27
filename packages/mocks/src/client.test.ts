import { expect, it } from 'vitest';
import { createMocks } from './client.js';
import { httpMock } from './definition.js';

it('binds controls to loopback and the requested dependency', async () => {
  const token = 'a'.repeat(48);
  for (const origin of [
    'https://invalid.example',
    'http://localhost:1234',
    'http://127.0.0.1:99999',
    'http://127.0.0.1:1234/foo',
  ]) {
    expect(() => createMocks({ pay: { origin, token } })).toThrow();
  }
  const mocks = createMocks({ pay: { origin: 'http://127.0.0.1:1234', token } });
  expect(Object.keys(mocks)).toEqual(['pay']);
  expect(JSON.stringify(mocks)).not.toContain(token);
  const wrong = httpMock('other').post('/charge').reply(200, {});
  await expect(mocks.use(wrong)).rejects.toThrow('Invalid HTTP mock data');
  await expect(mocks.pay.use(wrong)).rejects.toThrow('Invalid HTTP mock data');
  mocks.dispose();
  await expect(mocks.pay.calls()).rejects.toThrow('HTTP mock pay calls is unavailable');
});
