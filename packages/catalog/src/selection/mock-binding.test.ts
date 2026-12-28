import { expect, it } from 'vitest';

import { resolveCatalogEntry } from '../index.js';
import { validCatalogDocument } from '../test-fixtures/catalog-document.js';

function plan(mocks: Readonly<Record<string, { participant: string; environment: string }>>) {
  const base = validCatalogDocument();
  const config = {
    ...base,
    catalog: { default: 'orders', entries: { orders: { ...base.catalog.entries.orders, mocks } } },
  };
  return resolveCatalogEntry({
    catalog: { config, sourceFile: '/project/blackbox.config.yaml', projectDirectory: '/project' },
    selection: { kind: 'default-entry' },
  });
}

it('resolves an opt-in HTTP dependency to its exact owned application service', () => {
  const binding = { participant: 'api', environment: 'PAYMENT_MOCK_URL' };
  expect(plan({ payment: binding })).toMatchObject({
    mocks: { payment: { ...binding, service: 'api' } },
  });
});

it('blocks a typo or two peers competing for the same endpoint instead of silently falling back', () => {
  const binding = { participant: 'api', environment: 'PAYMENT_MOCK_URL' };
  expect(() => plan({ payment: { ...binding, participant: 'absent' } })).toThrow(
    /BLOCKED: mock payment on absent/u,
  );
  expect(() => plan({ payment: binding, other: binding })).toThrow(/BLOCKED: mock other on api/u);
});
