import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { validateInfrastructureInventory } from '../index.js';
import { discoverySkill } from '../skills.js';

function fixture() {
  const d = JSON.parse(
    readFileSync(new URL('examples/infrastructure.v1.json', discoverySkill.source), 'utf8'),
  );
  d.coverage = 'reviewed';
  delete d.evidence['gap.token'];
  d.unresolvedEvidenceIds = [];
  d.inputs = {
    url: {
      name: 'PAYMENT_URL',
      consumers: ['bb.payment'],
      roles: ['connectivity'],
      valueType: 'url',
      sensitivity: 'public',
      necessity: 'optional',
      phase: 'execution',
      availability: 'missing',
      resolution: { kind: 'unknown' },
      evidenceIds: ['src.route'],
    },
  };
  d.nodes.peer = { ...d.nodes['bb.base-image'], kind: 'external-service', lifecycle: 'external' };
  d.edges = {
    call: {
      kind: 'requires',
      from: 'bb.payment',
      to: 'peer',
      phase: 'execution',
      protocol: 'http',
      purpose: 'behavior',
      necessity: 'optional',
      condition: null,
      bindingId: 'url',
      evidenceIds: ['src.route'],
    },
  };
  return d;
}

test('permits a missing optional URL only for explicit optional execution behavior', () => {
  const d = fixture();
  assert.equal(validateInfrastructureInventory(d).inputs.url.resolution.kind, 'unknown');
  for (const override of [
    { purpose: 'operation' },
    { phase: 'startup' },
    { necessity: 'mandatory' },
    { bindingId: null },
  ]) {
    const bad = structuredClone(d);
    Object.assign(bad.edges.call, override);
    assert.throws(() => validateInfrastructureInventory(bad), /unresolved configuration/);
  }
});

test('requires matching edges for every consumer when the URL names a dependency', () => {
  const d = fixture();
  d.inputs.url.availability = 'present';
  d.inputs.url.resolution = { kind: 'endpoint', ref: 'peer' };
  validateInfrastructureInventory(d);
  d.inputs.url.consumers.push('bb.base-image');
  assert.throws(() => validateInfrastructureInventory(d), /every consumer/);
  d.inputs.url.consumers.pop();
  d.edges.call.bindingId = null;
  assert.throws(() => validateInfrastructureInventory(d), /every consumer/);
});

test('requires fixed bindings to cite a direct source on the edge in the consumer repository', () => {
  const d = fixture();
  d.inputs = {};
  d.edges.call.bindingId = null;
  d.edges.call.fixedBindingEvidenceId = 'src.route';
  validateInfrastructureInventory(d);
  d.edges.call.fixedBindingEvidenceId = 'src.auth';
  assert.throws(() => validateInfrastructureInventory(d), /direct source/);
  d.edges.call.evidenceIds.push('src.auth');
  d.repositories.other = { repository: 'org/other', revision: 'f'.repeat(40) };
  d.evidence['src.auth'].repositoryId = 'other';
  assert.throws(() => validateInfrastructureInventory(d), /direct source/);
  d.evidence['src.auth'] = { kind: 'inference', reasonCode: 'guess', basedOn: ['src.route'] };
  assert.throws(() => validateInfrastructureInventory(d), /direct source/);
});
