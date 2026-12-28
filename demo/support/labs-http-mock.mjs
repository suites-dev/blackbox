// Run against the disposable packed consumer after BLACKBOX_TEST_MOCKS=1 pnpm prepare:consumer.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  cleanupCapsuleAssets,
  verifyCapsuleAssetBoundary,
} from '../../scripts/consumer/capsule-asset-boundary.mjs';
import {
  runProofImageBaseline,
  runProofImageCapture,
  runProofImageCleanup,
} from './capsule-proof-image.mjs';

const execute = promisify(execFile);
const cwd = fileURLToPath(new URL('../../e2e/', import.meta.url));
const reports = join(cwd, '.blackbox', 'reports', 'labs-http-mock');
const alice = { userId: 'alice', paymentMethodId: 'pm_labs' };
const bob = { userId: 'bob', paymentMethodId: 'pm_declined' };
const empty = { total: 0, omitted: 0, calls: [] };
const approved = {
  sequence: 1,
  method: 'POST',
  path: '/v1/payment_intents',
  matched: true,
  status: 201,
};
const declined = { ...approved, sequence: 2, status: 402 };
const mismatch = { ...approved, matched: false, path: '[unmatched]', status: 503 };
const first = { total: 1, omitted: 0, calls: [approved] };

async function subscribe(cli, sessionId, name, body) {
  // Keep payment method identifiers out of the retained command line.
  const request = join('.blackbox', 'tmp', sessionId + '-' + body.userId + '.json');
  await writeFile(join(cwd, request), JSON.stringify(body), { mode: 0o600, flag: 'wx' });
  const run = await cli(
    'run',
    '--session',
    sessionId,
    '--name',
    name,
    '--via',
    'public-api',
    '--purpose',
    'stimulus',
    '--json',
    '--',
    'curl',
    '--silent',
    '--show-error',
    '--max-time',
    '20',
    '--json',
    '@' + request,
    '--write-out',
    '\\n%{http_code}',
    '/subscriptions',
  ).finally(() => rm(join(cwd, request)));
  assert.equal(run.kind, 'capsule-exec-completed');
  assert.equal(run.capsule, sessionId);
  assert.equal(run.outcome.kind, 'driver-completed');
  const { process } = run.outcome;
  assert.equal(process.kind, 'exited');
  assert.equal(process.exitCode, 0);
  const output = process.stdout.trimEnd();
  const split = output.lastIndexOf('\n');
  assert.ok(split > 0);
  return { status: Number(output.slice(split + 1)), body: JSON.parse(output.slice(0, split)) };
}

async function exercise(cli, sessionId) {
  async function mock(operation, ...args) {
    const result = await cli('mocks', operation, ...args, '--session', sessionId, '--json');
    assert.equal(result.kind, 'capsule-mocks');
    assert.equal(result.sessionId, sessionId);
    assert.equal(result.operation, operation);
    return result;
  }
  const calls = async () => (await mock('calls', 'payment')).journal;
  assert.deepEqual((await mock('list')).dependencies, ['payment']);
  await assert.rejects(
    mock('use', 'unbound', 'approved'),
    (error) => error.code !== 0 && /BLOCKED.*unbound.*not bound/u.test(error.stdout + error.stderr),
  );
  assert.deepEqual(await calls(), empty);
  await mock('use', 'payment', 'approved');
  const created = await subscribe(cli, sessionId, 'Create Alice subscription', alice);
  assert.equal(created.status, 201);
  assert.equal(created.body.subscription.status, 'active');
  assert.equal(created.body.paymentIntentId, 'pi_labs_42');
  assert.deepEqual(await calls(), first);
  const duplicate = await subscribe(cli, sessionId, 'Repeat Alice subscription', alice);
  assert.equal(duplicate.status, 409);
  assert.deepEqual(duplicate.body, { outcome: 'duplicate-subscription', userId: 'alice' });
  assert.deepEqual(await calls(), first, 'Duplicate subscription contacted the payment provider');
  await mock('use', 'payment', 'declined');
  const rejected = await subscribe(
    cli,
    sessionId,
    'Fixture maps payment HTTP 402 to service failure HTTP 500',
    bob,
  );
  // The fixture maps upstream HTTP errors to a generic service failure.
  assert.equal(rejected.status, 500);
  assert.equal(rejected.body.code, 'service-failure');
  const beforeReset = { total: 2, omitted: 0, calls: [approved, declined] };
  assert.deepEqual(await calls(), beforeReset);
  assert.deepEqual((await mock('reset', 'payment')).journal, beforeReset);
  assert.deepEqual(await calls(), empty);
  const unconfigured = await subscribe(cli, sessionId, 'Retry Bob after reset', bob);
  assert.equal(unconfigured.status, 500);
  assert.equal(unconfigured.body.code, 'service-failure');
  // Leave the last observation to the manager, with no final calls command.
  return {
    paymentIntentId: created.body.paymentIntentId,
    createdStatus: created.status,
    duplicateStatus: duplicate.status,
    callsAfterDuplicate: first.total,
    declinedStatus: rejected.status,
    declineMapping:
      'The fixture maps payment HTTP 402 to HTTP 500. It has no business decline response.',
    afterResetStatus: unconfigured.status,
    unboundRejected: true,
  };
}

async function exportReports(cli, sessionId, proof) {
  await cli('report', sessionId, '--json');
  const file = join(cwd, '.blackbox', 'reports', 'capsule-' + sessionId, 'capsule-report');
  const json = await readFile(file + '.json', 'utf8');
  const html = await readFile(file + '.html', 'utf8');
  const report = JSON.parse(json);
  assert.equal(report.kind, 'capsule-operational-report');
  assert.equal(report.session.sessionId, sessionId);
  assert.equal(report.lifecycle.kind, 'stopped');
  assert.equal(report.cleanup.kind, 'complete');
  assert.equal(report.activities.length, 4);
  assert.deepEqual(report.mocks, {
    omittedDependencies: 0,
    dependencies: [
      {
        dependency: 'payment',
        total: 3,
        sinceReset: 1,
        omittedCalls: 0,
        omittedEvents: 0,
        events: [
          { kind: 'configured', definition: 'approved' },
          { kind: 'interaction', ...approved },
          { kind: 'configured', definition: 'declined' },
          { kind: 'interaction', ...declined },
          { kind: 'reset' },
          { kind: 'interaction', ...mismatch },
        ],
      },
    ],
  });
  assert.ok(html.includes(sessionId) && html.includes('HTTP mocks'));
  assert.ok(html.includes(JSON.stringify(report.mocks)), 'HTML journal differs from native JSON');
  for (const output of [json, html]) {
    assert.doesNotMatch(
      output,
      /BLACKBOX_MOCK_TOKEN|pm_labs|pm_declined/u,
      'Mock credentials or request body in report',
    );
  }
  await writeFile(reports + '.json', json);
  await writeFile(reports + '.html', html);
  await writeFile(
    reports + '-proof.json',
    JSON.stringify(
      {
        sessionId,
        ...proof,
        cleanup: report.cleanup.kind,
      },
      null,
      2,
    ) + '\n',
  );
}

async function stopAndVerify(cli, session) {
  const stopped = await cli('down', session.sessionId, '--json');
  assert.equal(stopped.kind, 'capsule-stopped');
  assert.equal(stopped.sessionId, session.sessionId);
  assert.equal(stopped.cleanup, 'complete');
  await runProofImageCleanup();
  assert.equal(typeof session.composeProject, 'string');
  for (const resource of ['container', 'network', 'volume']) {
    const { stdout } = await execute('docker', [
      resource,
      'ls',
      ...(resource === 'container' ? ['--all'] : []),
      '--quiet',
      '--filter',
      'label=com.docker.compose.project=' + session.composeProject,
    ]);
    assert.equal(stdout.trim(), '', 'Leaked ' + resource + ' after Capsule teardown');
  }
}

async function missingBinding(blackboxBin) {
  // Keep the project path short enough for the Capsule manager's Unix socket on macOS.
  const project = await mkdtemp(join(cwd, 'neg-'));
  const entry = {
    kind: 'system',
    acquisition: { adapter: 'docker-compose@1', files: ['compose.yml'] },
    entrypoint: {
      participant: 'public-api',
      protocol: 'http',
      containerPort: 3000,
      readiness: { path: '/health', timeoutMs: 5000 },
    },
    participants: { 'public-api': { service: 'public-api', role: 'entrypoint', runtime: 'node' } },
    drivers: {},
    observation: {
      policyId: 'mock-preflight',
      boundaries: [{ id: 'effects.http', kind: 'http', authoritativeFor: ['HTTP effects'] }],
      requiredBoundaries: ['effects.http'],
      terminalObservationWindowMs: 5000,
      redaction: {
        requestBodies: 'not-captured',
        headers: ['authorization', 'cookie', 'set-cookie'],
        dynamicIdentifiers: 'normalized in effect identities and paths',
      },
    },
    mocks: { payment: { participant: 'public-api', environment: 'PAYMENT_MISSING_URL' } },
  };
  const config = {
    schemaVersion: 1,
    catalog: { default: 'negative', entries: { negative: entry } },
  };
  const service = {
    image: 'current-dev-compose-services:local',
    pull_policy: 'never',
    environment: { PORT: '3000' },
  };
  try {
    await cp(join(cwd, '.blackbox/mocks/runtime'), join(project, '.blackbox/mocks/runtime'), {
      recursive: true,
    });
    await writeFile(join(project, 'blackbox.config.yaml'), JSON.stringify(config));
    await writeFile(
      join(project, 'compose.yml'),
      JSON.stringify({ services: { 'public-api': service } }),
    );
    await assert.rejects(
      async () => {
        const { stdout } = await execute(
          blackboxBin,
          ['capsule', 'up', 'negative', '--non-interactive', '--json'],
          { cwd: project },
        );
        const { sessionId } = JSON.parse(stdout);
        await execute(blackboxBin, ['capsule', 'down', sessionId, '--json'], { cwd: project });
      },
      (error) =>
        error.code !== 0 &&
        /BLOCKED: mock payment, participant public-api, missing or conflicting endpoint binding PAYMENT_MISSING_URL/u.test(
          error.stdout + error.stderr,
        ),
    );
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

async function verifyPaymentBinding(session) {
  const apps = session.containers.filter(
    (c) => c.participant === 'public-api' && c.service === 'public-api',
  );
  assert.equal(apps.length, 1);
  const { containerId } = apps[0];
  assert.match(containerId, /^[0-9a-f]{64}$/u);
  const { stdout } = await execute('docker', [
    'ps',
    '--quiet',
    '--no-trunc',
    '--filter',
    'label=com.docker.compose.project=' + session.composeProject,
    '--filter',
    'label=com.docker.compose.service=public-api',
  ]);
  assert.equal(stdout.trim(), containerId);
  // Compare inside the owned container. No environment values leave it.
  await execute('docker', [
    'exec',
    containerId,
    'sh',
    '-ec',
    'test "$PAYMENT_MOCK_URL" = http://bb-mock-payment:8080 && test -z "${BLACKBOX_MOCK_TOKEN+x}"',
  ]);
}

async function run() {
  const { blackboxBin } = await verifyCapsuleAssetBoundary();
  async function cli(...args) {
    const { stdout } = await execute(blackboxBin, ['capsule', ...args], {
      cwd,
      maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  }
  await mkdir(join(cwd, '.blackbox', 'tmp'), { recursive: true });
  await missingBinding(blackboxBin);
  await runProofImageBaseline();
  const session = await cli('up', 'subscription-http-mock', '--non-interactive', '--json');
  let proof;
  try {
    assert.equal(session.kind, 'capsule-started');
    await writeFile(
      join(cwd, '.blackbox', 'tmp', 'proof-consumer-session.json'),
      JSON.stringify(session),
    );
    await runProofImageCapture();
    await verifyPaymentBinding(session);
    proof = await exercise(cli, session.sessionId);
  } finally {
    await stopAndVerify(cli, session);
  }
  await exportReports(cli, session.sessionId, {
    ...proof,
    missingBindingRejected: true,
    paymentEndpointVerified: true,
  });
}

try {
  await run();
} finally {
  await cleanupCapsuleAssets();
}
console.log('HTTP mock verified. Subscription, duplicate, decline, reset and cleanup passed.');
