import { expect, it } from 'vitest';

import { awaitReadiness, localReadinessUrl } from '../../execution/commands.js';
import { probeHealth } from './health.js';
import { contract, listener, ready, secret } from './test-fixtures/runtime.js';

it('does not follow redirects at startup or during verification', async (context) => {
  const { entrypoint, requests } = await listener(context, (req, res) => {
    if (req.url === '/health') {
      res.writeHead(302, { location: '/redirect-trap' }).end();
      return;
    }
    res.end(ready);
  });
  await expect(
    awaitReadiness({ entrypoint, path: '/health', timeoutMs: 150 }, true),
  ).rejects.toThrow('Readiness did not succeed');
  expect(await probeHealth(entrypoint, contract, new AbortController().signal)).toBe(
    'unexpected-status',
  );
  expect(requests.length).toBeGreaterThanOrEqual(2);
  expect(new Set(requests)).toEqual(new Set(['/health']));
});

it('keeps ordinary Capsule readiness on its own origin and preserves the last redirect cause', async (context) => {
  const { entrypoint, requests } = await listener(context, (_req, res) => {
    res.writeHead(307, { location: '/unexpected' }).end();
  });
  await expect(
    awaitReadiness({ entrypoint, path: '//outside.invalid/health', timeoutMs: 150 }),
  ).rejects.toThrow('acquired entrypoint');
  expect(requests).toEqual([]);
  await expect(
    awaitReadiness({ entrypoint, path: '/health', timeoutMs: 150 }),
  ).rejects.toMatchObject({
    cause: { message: 'Readiness returned HTTP 307' },
  });
  expect(requests).toEqual(['/health']);
});

it('enforces the verification startup deadline while preserving ordinary in-flight probe semantics', async (context) => {
  const { entrypoint, requests } = await listener(context, (_req, res) => {
    const response = setTimeout(() => {
      res.writeHead(204).end();
    }, 300);
    res.on('close', () => {
      clearTimeout(response);
    });
  });
  const input = { entrypoint, path: '/health', timeoutMs: 150 };
  await awaitReadiness(input);
  await expect(awaitReadiness(input, true)).rejects.toThrow(
    'Readiness did not succeed within 150ms',
  );
  expect(requests).toEqual(['/health', '/health']);
});

it.for([
  [200, '{"status":"degraded"}', 'unexpected-body'],
  [200, '{"status":"ready","private":"' + secret + '"}', 'unexpected-body'],
  [200, '{"status":"down","status":"ready"}', 'unexpected-body'],
  [200, ' '.repeat(4096) + ready, 'unexpected-body'],
  [201, ready, 'unexpected-status'],
  [503, ready, 'unexpected-status'],
  [200, '{ "status" : "ready" }\n', 'ready'],
] as const)(
  'checks HTTP %i with bounded exact JSON case %#',
  async ([status, body, actual], context) => {
    const { entrypoint } = await listener(context, (_req, res) => {
      res.writeHead(status).end(body);
    });
    expect(await probeHealth(entrypoint, contract, new AbortController().signal)).toBe(actual);
  },
);

it('honors a configured value and rejects a healthy but unexpected response', async (context) => {
  const { entrypoint } = await listener(context, (_req, res) => {
    res.end(ready);
  });
  const expected = { ...contract, expect: { ...contract.expect, json: { status: 'up' } } };
  expect(await probeHealth(entrypoint, expected, new AbortController().signal)).toBe(
    'unexpected-body',
  );
});

it('expires during response body consumption even after full JSON arrives', async (context) => {
  const { entrypoint, requests } = await listener(context, (_req, res) => {
    res.write(ready);
  });
  expect(
    await probeHealth(entrypoint, { ...contract, timeoutMs: 150 }, new AbortController().signal),
  ).toBe('timeout');
  expect(requests).toEqual(['/health']);
});

it('aborts an outstanding response without exposing headers or payload', async (context) => {
  const abort = new AbortController();
  const { entrypoint } = await listener(context, (_req, res) => {
    res.write(secret);
    abort.abort();
  });
  expect(await probeHealth(entrypoint, contract, abort.signal)).toBe('cancelled');
});

it('rejects unsafe hosts, origins and paths before any request', async (context) => {
  const { entrypoint, requests } = await listener(context, (_req, res) => {
    res.end(ready);
  });
  const signal = new AbortController().signal;
  for (const path of [
    '//elsewhere.invalid',
    'http://example.invalid',
    '/../bad',
    '/%2fhealth',
    '/health?q=1',
    '/health#frag',
    '/\\bad',
  ]) {
    expect(await probeHealth(entrypoint, { ...contract, path }, signal)).toBe('unsafe-endpoint');
  }
  expect(() =>
    localReadinessUrl(
      {
        ...entrypoint,
        host: 'outside.invalid',
        url: 'http://outside.invalid:' + String(entrypoint.port),
      },
      '/health',
    ),
  ).toThrow();
  expect(
    await probeHealth({ ...entrypoint, url: entrypoint.url + '/altered' }, contract, signal),
  ).toBe('unsafe-endpoint');
  expect(requests).toEqual([]);
});
