import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import {
  INFRASTRUCTURE_INVENTORY_MAX_BYTES,
  InfrastructureInventoryError,
  parseInfrastructureInventory,
  validateInfrastructureInventory,
} from '../index.js';
import { discoverySkill } from '../skills.js';

const source = readFileSync(
  new URL('examples/infrastructure.v1.json', discoverySkill.source),
  'utf8',
);
const token = 'bb.payment.token';
const image = 'bb.payment.base-image';
const canary = 'synthetic-secret-value';

// Mutations deliberately cross the type boundary before validation.
type Document = Record<string, any>;
function reviewed(): Document {
  const d = JSON.parse(source);
  delete d.evidence['gap.token'];
  d.unresolvedEvidenceIds = [];
  const credential = d.inputs[token];
  credential.evidenceIds = ['src.auth'];
  credential.resolution = { kind: 'generated', ref: 'attempt.token' };
  credential.availability = 'present';
  d.coverage = 'reviewed';
  return d;
}

test('ships a source-backed partial inventory without execution or secret material', () => {
  const d = parseInfrastructureInventory(source);
  assert.equal(d.coverage, 'partial');
  assert.deepEqual(d.unresolvedEvidenceIds, ['gap.token']);
  assert.equal(d.inputs[token].sensitivity, 'secret');
  assert.deepEqual(d.inputs[token].resolution, { kind: 'unknown' });
  assert.equal(d.nodes['bb.payment'].management, 'managed');
  assert.equal(d.nodes[d.edges[image].to].management, 'unmanaged');
  assert.equal(d.edges[image].phase, 'build');
  assert.deepEqual(d, JSON.parse(source));
});

test('keeps stable identities, pinned cross-repository provenance and separate operational and behavior edges', () => {
  const d = reviewed();
  d.repositories.shop = { repository: 'org/shop', revision: 'f'.repeat(40) };
  d.evidence.shop = { kind: 'source', repositoryId: 'shop', path: 'api.ts', locator: 'request' };
  d.evidence.route = {
    kind: 'inference',
    basedOn: ['shop', 'src.route'],
    reasonCode: 'http-client',
  };
  d.nodes.api = {
    ...d.nodes['bb.payment'],
    service: 'api',
    repositoryId: 'shop',
    evidenceIds: ['shop'],
  };
  d.inputs.target = {
    ...d.inputs['bb.payment.port'],
    name: 'PAYMENT_URL',
    roles: ['connectivity'],
    valueType: 'url',
    consumers: ['api'],
    necessity: 'mandatory',
    resolution: { kind: 'endpoint', ref: 'bb.payment' },
    evidenceIds: ['shop'],
  };
  d.edges.ready = {
    ...d.edges[image],
    from: 'api',
    to: 'bb.payment',
    phase: 'startup',
    protocol: 'http',
    bindingId: 'target',
    evidenceIds: ['route'],
  };
  d.edges.create = {
    ...d.edges.ready,
    purpose: 'behavior',
    phase: 'execution',
    condition: 'subscription-requested',
    necessity: 'conditional',
  };
  const result = validateInfrastructureInventory(d);
  assert.equal(result.edges.ready.purpose, 'operation');
  assert.equal(result.edges.create.purpose, 'behavior');
  d.evidence.shop.path = 'src/moved.ts';
  assert.deepEqual(parseInfrastructureInventory(JSON.stringify(d)).edges, result.edges);
  d.inputs.target.resolution.ref = 'bb.base-image';
  assert.throws(() => validateInfrastructureInventory(d), /different endpoint/);
});

test('rejects duplicate keys before narrowing even when JSON.parse would hide a literal', () => {
  const duplicate = source.replace(
    '"sensitivity":',
    '"sensitiv\\u0069ty":"' + canary + '","sensitivity":',
  );
  assert.deepEqual(JSON.parse(duplicate), JSON.parse(source));
  assert.throws(() => parseInfrastructureInventory(duplicate), /Duplicate inventory member/);
});

test('bounds JSON bytes and suppresses parser diagnostics containing input text', () => {
  assert.throws(
    () => parseInfrastructureInventory(' '.repeat(INFRASTRUCTURE_INVENTORY_MAX_BYTES) + source),
    /1 MiB/,
  );
  assert.throws(() => parseInfrastructureInventory('{' + canary), {
    name: 'InfrastructureInventoryError',
    message: 'Invalid or excessively nested inventory JSON.',
  });
});

test('rejects a long inference chain even when shorter prefixes were already cached', () => {
  const d = reviewed();
  let parent = 'src.route';
  for (let n = 0; n < 63; n++) {
    const id = 'proof.' + String(n);
    d.evidence[id] = { kind: 'inference', basedOn: [parent], reasonCode: 'related' };
    parent = id;
  }
  validateInfrastructureInventory(d);
  d.evidence.more = { kind: 'inference', basedOn: [parent], reasonCode: 'related' };
  assert.throws(() => validateInfrastructureInventory(d), /exceeds 64/);
});

const closed = /closed infrastructure/;
const cases = [
  ['credential literal', (d) => (d.inputs[token].value = canary), closed],
  [
    'credential in a reference',
    (d) => (d.inputs[token].resolution.ref = 'https://user:' + canary + '@host'),
    closed,
  ],
  ['implicit secret default', (d) => (d.inputs[token].resolution = { kind: 'default' }), closed],
  [
    'unknown sensitivity with a public reference',
    (d) => (d.inputs['bb.payment.port'].sensitivity = 'unknown'),
    closed,
  ],
  ['public authentication', (d) => (d.inputs[token].sensitivity = 'public'), /protected handling/],
  ['missing sensitivity', (d) => delete d.inputs[token].sensitivity, closed],
  ['invented runtime verdict', (d) => (d.operable = true), closed],
  [
    'executable bootstrap',
    (d) => (d.nodes['bb.payment'].bootstrap = 'run --token=' + canary),
    closed,
  ],
  ['redirecting probe', (d) => (d.nodes['bb.payment'].readiness.path = '//example.org'), closed],
  ['invalid port', (d) => (d.nodes['bb.payment'].readiness.port = 65536), closed],
  ['mutable branch pin', (d) => (d.repositories['suites.blackbox'].revision = 'main'), closed],
  ['source escape', (d) => (d.evidence['src.auth'].path = 'src/../keys'), closed],
  ['prototype key', (d) => (d.nodes.constructor = d.nodes['bb.payment']), closed],
  ['missing conditional edge predicate', (d) => (d.edges[image].necessity = 'conditional'), closed],
  [
    'unknown source repository',
    (d) => (d.evidence['src.route'].repositoryId = 'missing'),
    /source repository/,
  ],
  [
    'unknown node repository',
    (d) => (d.nodes['bb.payment'].repositoryId = 'missing'),
    /node repository/,
  ],
  ['unknown proof', (d) => (d.edges[image].evidenceIds = ['missing']), /observation evidence/],
  ['unknown prerequisite', (d) => (d.edges[image].to = 'missing'), /dependency endpoint/],
  ['wrong consumer', (d) => (d.inputs[token].consumers = ['missing']), /configuration consumer/],
  ['duplicate consumer input', (d) => (d.inputs.copy = d.inputs[token]), /Duplicate consumer/],
  ['duplicate service', (d) => (d.nodes.copy = d.nodes['bb.payment']), /Duplicate service/],
  ['missing binding', (d) => (d.edges[image].bindingId = 'missing'), /dependency binding/],
  [
    'wrong binding consumer',
    (d) => {
      d.edges[image].bindingId = token;
      d.inputs[token].consumers = ['bb.base-image'];
    },
    /different consumer/,
  ],
  [
    'unknown project reference',
    (d) => (d.inputs['bb.payment.port'].resolution.ref = 'missing'),
    /source evidence/,
  ],
  [
    'inference loop',
    (d) => (d.evidence.loop = { kind: 'inference', basedOn: ['loop'], reasonCode: 'guess' }),
    /Circular/,
  ],
  [
    'unlisted gap',
    (d) => (d.evidence.gap = { kind: 'unresolved', reasonCode: 'missing' }),
    /Unlisted/,
  ],
  [
    'invented gap',
    (d) => (d.unresolvedEvidenceIds = ['src.auth']),
    /unresolved evidence reference/,
  ],
  [
    'concealed gap',
    (d) => {
      d.evidence.gap = { kind: 'unresolved', reasonCode: 'pending' };
      d.unresolvedEvidenceIds = ['gap'];
    },
    /unresolved evidence\./,
  ],
  [
    'external service with Compose binding',
    (d) => Object.assign(d.nodes['bb.base-image'], { kind: 'external-service', service: 'peer' }),
    /External service/,
  ],
  [
    'missing inference source',
    (d) => (d.evidence.inferred = { kind: 'inference', basedOn: ['missing'], reasonCode: 'guess' }),
    /Missing evidence/,
  ],
  ['unknown bootstrap', (d) => (d.nodes['bb.payment'].bootstrap = 'unknown'), /unresolved node/],
  [
    'missing required input',
    (d) => (d.inputs[token].availability = 'missing'),
    /unresolved configuration/,
  ],
  ['unknown edge scope', (d) => (d.edges[image].purpose = 'unknown'), /unresolved dependency/],
] satisfies [string, (d: Document) => void, RegExp][];

for (const [name, mutate, reason] of cases) {
  test('rejects ' + name + ' without echoing input', () => {
    const d = reviewed();
    validateInfrastructureInventory(d);
    mutate(d);
    assert.throws(
      () => parseInfrastructureInventory(JSON.stringify(d)),
      (error: unknown) => {
        assert.ok(error instanceof InfrastructureInventoryError);
        assert.match(error.message, reason);
        assert.ok(!error.message.includes(canary));
        return true;
      },
    );
  });
}
