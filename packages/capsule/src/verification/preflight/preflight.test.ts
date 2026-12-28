import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { discoverySkill } from '@suites/blackbox-discovery/skills';
import { executeVerification } from '../execute.js';
import { verificationReceipt } from '../runtime/types.js';
import { preflight } from './index.js';

const signal = new AbortController().signal;
const sensitive = 'synthetic-secret-canary';

function catalog() {
  const entry = {
    kind: 'subsystem',
    acquisition: { adapter: 'docker-compose@1', files: ['compose.yml'] },
    entrypoint: {
      participant: 'api',
      protocol: 'http',
      containerPort: 8080,
      readiness: { path: '/health', timeoutMs: 1000 },
    },
    participants: { api: { service: 'payment-mock', role: 'entrypoint', runtime: 'node' } },
    drivers: {},
    observation: {
      policyId: 'none',
      boundaries: [],
      requiredBoundaries: [],
      terminalObservationWindowMs: 0,
      redaction: { requestBodies: 'not-captured', headers: [], dynamicIdentifiers: 'omitted' },
    },
  };
  return { schemaVersion: 1, catalog: { default: 'demo', entries: { demo: entry } } };
}

async function fixture() {
  const source = await readFile(
    new URL('examples/infrastructure.v1.json', discoverySkill.source),
    'utf8',
  );
  const inventory = JSON.parse(source);
  delete inventory.evidence['gap.token'];
  inventory.coverage = 'reviewed';
  inventory.unresolvedEvidenceIds = [];
  Object.assign(inventory.inputs['bb.payment.token'], {
    evidenceIds: ['src.auth'],
    availability: 'present',
    resolution: { kind: 'generated', ref: 'attempt.token' },
  });
  const compose = {
    services: {
      'payment-mock': {
        image: 'local',
        ports: ['127.0.0.1::8080'],
        environment: { PORT: 8080, FIXTURE_CONTROL_TOKEN: '${FIXTURE_CONTROL_TOKEN:-local}' },
      },
    },
  };
  const documents = { inventory, compose, config: catalog() };
  const projectDirectory = await mkdtemp(join(tmpdir(), 'bb-ops-'));
  const request = {
    projectDirectory,
    inventory: 'inventory.json',
    requirements: 'requirements.json',
    entry: 'demo',
  };
  const put = async (name: string, document: unknown) => {
    const text = JSON.stringify(document);
    await writeFile(join(projectDirectory, name), text);
    return createHash('sha256').update(text).digest('hex');
  };
  async function provision() {
    const requirements = {
      schemaVersion: 1,
      kind: 'operational-requirements',
      entryId: 'demo',
      participantId: 'bb.payment',
      inventoryDigest: await put(request.inventory, inventory),
      catalogDigest: await put('blackbox.config.yaml', documents.config),
      composeDigest: await put('compose.yml', compose),
      health: {
        path: '/health',
        port: 8080,
        timeoutMs: 5000,
        expect: { httpStatus: 200, json: { status: 'ready' } },
      },
      livenessMs: 10000,
    };
    await put(request.requirements, requirements);
    return requirements;
  }
  return {
    ...documents,
    request,
    put,
    provision,
    dispose: () => rm(projectDirectory, { recursive: true, force: true }),
  };
}

test('binds all four documents, resolves a logical ID to a service and generates a fresh secret per attempt', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.dispose);
  const requirements = await f.provision();
  const first = await preflight(f.request, signal);
  const second = await preflight(f.request, signal);
  assert.deepEqual(first.requirements, requirements);
  assert.equal(Reflect.set(first.requirements.health.expect.json, 'status', 'tampered'), false);
  assert.equal(Reflect.set(first.requirements.health, 'expect', {}), false);
  assert.equal(Reflect.set(first.requirements, 'health', {}), false);
  assert.deepEqual(first.requirements, requirements);
  assert.equal(first.service, 'payment-mock');
  assert.equal(first.catalogParticipant, 'api');
  assert.match(first.environment.FIXTURE_CONTROL_TOKEN, /^[a-f0-9]{64}$/u);
  assert.notEqual(
    first.environment.FIXTURE_CONTROL_TOKEN,
    second.environment.FIXTURE_CONTROL_TOKEN,
  );
  assert.equal(await first.isCurrent(), true);
  for (const name of [
    'compose.yml',
    'blackbox.config.yaml',
    'inventory.json',
    'requirements.json',
  ]) {
    await f.put(name, {});
    assert.equal(await first.isCurrent(), false);
    await f.provision();
    assert.equal(await first.isCurrent(), true);
  }
});

test('blocks stale and unsupported scope before acquisition even when changed documents are rehashed', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.dispose);
  const entry = f.config.catalog.entries.demo;
  const service = f.compose.services['payment-mock'];
  const blocked = async (code: string) => {
    await f.provision();
    await assert.rejects(preflight(f.request, signal), { verdict: 'blocked', code });
  };
  await f.provision();
  await f.put('compose.yml', {});
  await assert.rejects(preflight(f.request, signal), { code: 'compose-digest-mismatch' });
  f.inventory.coverage = 'partial';
  await blocked('reviewed-inventory-required');
  f.inventory.coverage = 'reviewed';
  entry.kind = 'system';
  await blocked('single-subsystem-service-required');
  entry.kind = 'subsystem';
  entry.entrypoint.readiness.path = '/wrong';
  await blocked('readiness-mismatch');
  entry.entrypoint.readiness.path = '/health';
  service.ports = ['0.0.0.0::8080'];
  await blocked('loopback-port-required');
  service.ports = ['127.0.0.1::8080'];
  service.environment.FIXTURE_CONTROL_TOKEN = sensitive;
  await blocked('unsupported-input');
  Object.assign(f.compose.services, { peer: service });
  await blocked('single-compose-service-required');
});

test('rejects duplicate JSON keys, secret fields, unsafe paths and unbounded probes without reflecting values', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.dispose);
  const plan = await f.provision();
  const constraints = [
    { ...plan, livenessMs: 9999 },
    { ...plan, livenessMs: 60001 },
    { ...plan, token: sensitive },
    { ...plan, health: { ...plan.health, path: '//other' } },
    { ...plan, health: { ...plan.health, timeoutMs: 30001 } },
    { ...plan, health: { ...plan.health, expect: { httpStatus: 200 } } },
  ];
  const invalid = async () => {
    const result = await executeVerification(f.request, {
      preflight,
      verify: () => {
        throw new Error('unexpected acquisition');
      },
      retain: () => {
        throw new Error('unexpected receipt');
      },
    });
    assert.equal(result.verdict, 'invalid');
    assert.equal(result.sessionId, null);
    assert.ok(!JSON.stringify(result).includes(sensitive));
  };
  for (const constraint of constraints) {
    await f.put(f.request.requirements, constraint);
    await invalid();
  }
  await writeFile(
    join(f.request.projectDirectory, f.request.requirements),
    '{"entryId":"' + sensitive + '",' + JSON.stringify(plan).slice(1),
  );
  await invalid();
});

test('retention failure cannot produce success or leak the generated value, and interrupt listeners are scoped', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.dispose);
  await f.provision();
  const listeners = () => [process.listeners('SIGINT'), process.listeners('SIGTERM')];
  const previous = listeners();
  const result = await executeVerification(f.request, {
    preflight,
    verify: (input) =>
      Promise.resolve(
        verificationReceipt(
          {
            ...input.requirements,
            requirementsDigest: input.requirementsDigest,
            sessionId: 'one-two-three',
            checkedAt: new Date().toISOString(),
          },
          { acquisition: 'started', liveness: 'running', health: 'ready', cleanup: 'verified' },
        ),
      ),
    retain: () => Promise.reject(new Error(sensitive)),
  });
  assert.deepEqual(result, {
    kind: 'environment-verification',
    verdict: 'inconclusive',
    sessionId: 'one-two-three',
    artifacts: null,
    diagnostics: ['retention-failed'],
  });
  assert.deepEqual(listeners(), previous);
});

test('blocks catalog mock peers outside the reviewed standalone service', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.dispose);
  Object.assign(f.config.catalog.entries.demo, {
    mocks: { gateway: { participant: 'api', environment: 'GATEWAY_URL' } },
  });
  await f.provision();
  await assert.rejects(preflight(f.request, signal), {
    verdict: 'blocked',
    code: 'runtime-dependencies-unsupported',
  });
});
