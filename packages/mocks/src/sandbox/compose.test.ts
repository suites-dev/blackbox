import { expect, it } from 'vitest';

import { composePatch, requireOverride } from './compose.js';

const peer = {
  name: 'payment',
  service: 'bb-mock-payment',
  token: 'a'.repeat(64),
  binding: { participant: 'gateway', service: 'api', environment: 'PAYMENT_URL' },
};

it('requires the exact application endpoint before Compose can acquire any resource', () => {
  const api = { environment: { PAYMENT_URL: 'https://must-never-appear.invalid' } };
  expect(() => {
    requireOverride(peer, { api });
  }).not.toThrow();
  for (const services of [
    {},
    { worker: api },
    { api: { environment: { OTHER_URL: 'no' } } },
    { api: { environment: { PAYMENT_URL: null } } },
    { api, [peer.service]: {} },
  ]) {
    expect(() => {
      requireOverride(peer, services);
    }).toThrow(/BLOCKED: mock payment, participant gateway, .*PAYMENT_URL/u);
    expect(() => {
      requireOverride(peer, services);
    }).not.toThrow(/must-never-appear|a{64}/u);
  }
});

it('never replaces command, proxy or other non-endpoint environment variables', () => {
  for (const environment of ['NODE_OPTIONS', 'PATH', 'HTTP_PROXY', 'DB_PASSWORD']) {
    expect(() => {
      requireOverride(
        { ...peer, binding: { ...peer.binding, environment } },
        { api: { environment: { [environment]: 'fixture' } } },
      );
    }).toThrow(/BLOCKED/u);
  }
});

it('rewrites only the selected URL and keeps control and bearer credentials out of the app', () => {
  const api = { environment: { PAYMENT_URL: 'https://real.invalid' }, networks: { default: null } };
  const overlay = composePatch({ api }, [peer], '/trusted/runtime', {
    name: 'project',
    networks: { default: { name: 'project_default' } },
  });
  expect(overlay.services).toMatchObject({
    api: {
      environment: { PAYMENT_URL: 'http://bb-mock-payment:8080' },
      depends_on: { 'bb-mock-payment': { condition: 'service_healthy' } },
    },
    'bb-mock-payment': {
      ports: ['127.0.0.1::9090'],
      networks: ['default'],
      environment: { BLACKBOX_MOCK_TOKEN: peer.token, BLACKBOX_MOCK_NAME: 'payment' },
    },
  });
  expect(JSON.stringify(overlay.services.api)).not.toContain(peer.token);
  expect(JSON.stringify(overlay)).not.toContain('real.invalid');
  expect(api.environment.PAYMENT_URL).toBe('https://real.invalid');
});

it('shares a sandbox network without copying aliases or connecting to external networks', () => {
  const api = {
    environment: { PAYMENT_URL: 'example' },
    networks: { shared: null, backend: { aliases: ['api'] } },
  };
  const networks = {
    shared: { name: 'shared', external: true },
    backend: { name: 'project_backend' },
  };
  const overlay = composePatch({ api }, [peer], '/runtime', { name: 'project', networks });
  expect(overlay.services[peer.service]).toMatchObject({ networks: ['backend'] });
  expect(overlay.services.api).not.toHaveProperty('networks');
  for (const mode of [
    { network_mode: 'host' },
    { networks: { shared: null } },
    { networks: { missing: null } },
    { networks: {} },
  ]) {
    expect(() =>
      composePatch({ api: { environment: api.environment, ...mode } }, [peer], '/runtime', {
        name: 'project',
        networks,
      }),
    ).toThrow(/BLOCKED.*network/u);
  }
});

it('omits only internal control publications and keeps the selected binding', () => {
  const api = {
    environment: { PAYMENT_URL: 'blocked' },
    networks: { private: null, default: null },
  };
  const overlay = composePatch({ api }, [peer], '/runtime', {
    name: 'project',
    networks: {
      private: { name: 'project_private', internal: true },
      default: { name: 'project_default' },
    },
  });
  expect(overlay.privatePeers).toEqual(new Set([peer.service]));
  expect(overlay.services[peer.service]).not.toHaveProperty('ports');
  expect(overlay.services[peer.service]).toMatchObject({ networks: ['private'] });
  expect(overlay.services.api).toMatchObject({
    environment: { PAYMENT_URL: 'http://bb-mock-payment:8080' },
  });
  expect(JSON.stringify(overlay.services.api)).not.toContain(peer.token);
});

it('rejects ambiguous internal network metadata before choosing a public endpoint', () => {
  const api = { environment: { PAYMENT_URL: 'blocked' }, networks: { backend: null } };
  expect(() =>
    composePatch({ api }, [peer], '/runtime', {
      name: 'project',
      networks: { backend: { name: 'project_backend', internal: 'true' } },
    }),
  ).toThrow(/BLOCKED/u);
});
