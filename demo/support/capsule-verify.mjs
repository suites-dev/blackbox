// Run from the checkout after pnpm run prepare:consumer. Only the installed CLI
// drives acquisition, verification, reporting and release. The harness observes
// the live listener independently and stops exactly one owned test container.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  cleanupCapsuleAssets,
  verifyCapsuleAssetBoundary,
} from '../../scripts/consumer/capsule-asset-boundary.mjs';
import {
  assertRedacted,
  assertReleased,
  imageBaseline,
  probe,
  project,
  releaseImages,
  running,
  sessions,
  stopOwned,
} from './capsule-verify-ownership.mjs';
import { publishJourney, retainAttempt, save } from './capsule-verify-evidence.mjs';

const failures = [];
const inventory = '.blackbox/verification/payment-mock.inventory.json';
const standard = '.blackbox/verification/payment-mock.requirements.json';
const output = join(project, 'test-results/capsule-verify');
const active = new Set();
const attempts = [];
const { blackboxBin, assetRoot } = await verifyCapsuleAssetBoundary();
let interrupted = false;

function cancel() {
  interrupted = true;
  for (const command of active) command.child.kill('SIGTERM');
}
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);

function cli(args) {
  assert.ok(!interrupted, 'Verification journey cancelled');
  const { promise, resolve: done } = Promise.withResolvers();
  const child = execFile(
    blackboxBin,
    args,
    { cwd: project, timeout: 300000, maxBuffer: 8388608 },
    (error, stdout, stderr) => done({ exit: error ? error.code : 0, stdout, stderr }),
  );
  const command = { child, promise };
  active.add(command);
  promise.then(() => active.delete(command));
  return command;
}

async function result(command, expected) {
  const { exit, stdout, stderr } = await command.promise;
  assertRedacted(stdout + stderr);
  assert.equal(exit, expected);
  return stdout;
}

function verify(path) {
  return cli([
    'capsule',
    'verify',
    '--entry',
    'payment-mock',
    '--inventory',
    inventory,
    '--requirements',
    path,
    '--json',
  ]);
}

async function start(label, path = standard) {
  console.log('Checking ' + label);
  const before = sessions();
  const command = verify(path);
  const live = await running(before, command.child);
  return { label, path, command, live };
}

function digest(path) {
  return createHash('sha256')
    .update(readFileSync(join(project, path)))
    .digest('hex');
}

function retained(attempt, extension) {
  const expected = join(
    project,
    '.blackbox/experiments',
    'capsule-' + attempt.live.sessionId,
    'verification.' + extension,
  );
  assert.equal(realpathSync(expected), expected);
  return readFileSync(expected, 'utf8');
}

function checkReceipt(attempt, response, json, html) {
  const receipt = JSON.parse(json);
  const { label, live, path } = attempt;
  const stopped = label === 'interrupted';
  const wrong = label === 'wrong-body';
  const verdict = stopped || wrong ? 'failed' : 'passed';
  assert.equal(response.kind, 'environment-verification');
  assert.equal(response.sessionId, live.sessionId);
  assert.equal(response.verdict, verdict);
  assert.deepEqual(response.diagnostics, receipt.diagnostics);
  assert.equal(receipt.kind, 'capsule-environment-verification');
  assert.equal(receipt.entryId, 'payment-mock');
  assert.equal(receipt.sessionId, live.sessionId);
  assert.equal(receipt.verdict, verdict);
  assert.equal(receipt.cleanup, 'verified');
  assert.equal(receipt.inventoryDigest, digest(inventory));
  assert.equal(receipt.catalogDigest, digest('blackbox.config.yaml'));
  assert.equal(receipt.composeDigest, digest('.blackbox/catalog/payment-mock-image.yml'));
  assert.equal(receipt.requirementsDigest, digest(path));
  const check = (expectation, actual, status = 'passed') => ({
    participant: 'bb.payment',
    expectation,
    actual,
    status,
  });
  assert.deepEqual(receipt.checks, [
    check('acquired', 'started'),
    stopped ? check('owned-running', 'not-running', 'failed') : check('owned-running', 'running'),
    stopped
      ? check('http-ready', 'not-probed', 'unavailable')
      : wrong
        ? check('http-ready', 'unexpected-body', 'failed')
        : check('http-ready', 'ready'),
  ]);
  assert.ok(html.includes('Operational verification · ' + verdict));
  assert.ok(html.includes('Cleanup: verified'));
  assert.ok(html.includes(live.sessionId) && html.includes(receipt.requirementsDigest));
  for (const { actual, status } of receipt.checks) {
    assert.ok(
      html.includes('<td>' + actual + '</td><td>' + status + '</td>'),
      'Missing HTML check result',
    );
  }
  return receipt;
}

async function finish(attempt) {
  const { label, command, live } = attempt;
  const expected = label === 'interrupted' || label === 'wrong-body' ? 1 : 0;
  await command.promise;
  const report = ['capsule', 'report', live.sessionId, '--format'];
  const receipt = await retainAttempt({
    output,
    failures,
    label,
    sessionId: live.sessionId,
    read: {
      'verification.json': () => retained(attempt, 'json'),
      'verification.html': () => retained(attempt, 'html'),
      'capsule-report.json': () => result(cli([...report, 'json', '--output', '-']), 0),
      'capsule-report.html': async () => {
        await result(cli([...report, 'html']), 0);
        const file = join(
          project,
          '.blackbox/reports',
          'capsule-' + live.sessionId,
          'capsule-report.html',
        );
        assert.equal(realpathSync(file), file);
        return readFileSync(file, 'utf8');
      },
    },
    release: () => assertReleased(live),
    async validate(evidence) {
      const response = JSON.parse(await result(command, expected));
      for (const extension of ['json', 'html']) {
        assert.equal(
          realpathSync(resolve(project, response.artifacts[extension])),
          join(
            project,
            '.blackbox/experiments',
            'capsule-' + live.sessionId,
            'verification.' + extension,
          ),
        );
      }
      const verified = checkReceipt(
        attempt,
        response,
        evidence['verification.json'],
        evidence['verification.html'],
      );
      const native = JSON.parse(evidence['capsule-report.json']);
      assert.equal(native.kind, 'capsule-operational-report');
      assert.equal(native.session.sessionId, live.sessionId);
      assert.equal(native.lifecycle.kind, 'stopped');
      assert.equal(native.cleanup.kind, 'complete');
      assert.deepEqual(native.verification, verified);
      const snapshot = evidence['capsule-report.html'];
      assert.ok(snapshot.includes('Operational verification') && snapshot.includes(live.sessionId));
      const embedded = snapshot.match(
        /const capsuleReportData=(\{.*?\});BlackboxReportViews\.capsule\.render/su,
      );
      assert.ok(embedded, 'Missing embedded report');
      assert.deepEqual(JSON.parse(embedded[1]).verification, verified);
      return verified;
    },
  });
  attempts.push({
    label,
    ...live,
    verdict: receipt.verdict,
    exit: expected,
    cleanup: receipt.cleanup,
  });
}

async function journey() {
  const requirements = JSON.parse(readFileSync(join(project, standard), 'utf8'));
  const tmp = mkdtempSync(join(project, '.blackbox/tmp/verify-'));
  function variant(name, change) {
    const plan = structuredClone(requirements);
    change(plan);
    save(tmp, name, JSON.stringify(plan));
    return relative(project, join(tmp, name));
  }
  const validated = JSON.parse(await result(cli(['catalog', 'validate', '--json']), 0));
  assert.equal(validated.ok, true);
  const listed = JSON.parse(await result(cli(['catalog', 'ls', '--json']), 0));
  assert.ok(listed.entries.some((entry) => entry.id === 'payment-mock'));
  const before = sessions();
  const stale = variant('stale.json', (plan) => {
    plan.inventoryDigest = '0'.repeat(64);
  });
  const blocked = JSON.parse(await result(verify(stale), 2));
  assert.equal(blocked.verdict, 'blocked');
  assert.deepEqual(blocked.diagnostics, ['inventory-digest-mismatch']);
  assert.equal(blocked.artifacts, null);
  assert.equal(blocked.sessionId, null);
  assert.deepEqual(sessions(), before);

  const wrong = variant('wrong.json', (plan) => {
    plan.health.expect.json.status = 'wrong';
  });
  for (const [label, path] of [
    ['healthy', standard],
    ['wrong-body', wrong],
  ]) {
    const attempt = await start(label, path);
    await probe(attempt.live);
    await finish(attempt);
  }

  // Wait for the first acquisition before starting the second build. Keep the
  // same two attempts live for both directions of the credential check.
  const extended = variant('extended.json', (plan) => {
    plan.livenessMs = 60000;
  });
  const first = await start('interrupted', extended);
  const second = await start(
    'survivor',
    variant('survivor.json', (plan) => {
      plan.livenessMs = 30000;
    }),
  );
  assert.notEqual(first.live.port, second.live.port);
  const left = await probe(first.live, second.live);
  const right = await probe(second.live, first.live);
  stopOwned(first.live, first.command.child);
  const survivor = await probe(second.live);
  try {
    await finish(first);
  } finally {
    await finish(second);
  }

  const repeat = await start('repeat');
  await probe(repeat.live);
  await finish(repeat);
  for (const field of ['sessionId', 'executionId', 'projectName', 'containerId']) {
    assert.equal(new Set(attempts.map((row) => row[field])).size, 5, 'Attempt reused ' + field);
  }
  assert.deepEqual(
    sessions(),
    [...before, ...attempts.map((row) => 'capsule-' + row.sessionId)].sort(),
  );
  return {
    kind: 'capsule-verification-journey',
    staleInventory: blocked.verdict,
    overlap: { interrupted: left, survivor: right },
    afterPeerStop: survivor,
    attempts,
  };
}

mkdirSync(join(project, 'test-results'), { recursive: true });
mkdirSync(output, { mode: 0o700 });
await publishJourney(output, failures, async () => {
  let proof;
  try {
    const baseline = imageBaseline();
    try {
      proof = await journey();
    } finally {
      if (active.size) {
        cancel();
        await Promise.all([...active].map((command) => command.promise));
      }
      releaseImages(baseline);
    }
  } finally {
    await cleanupCapsuleAssets();
    assert.equal(existsSync(assetRoot), false);
  }
  assert.equal(interrupted, false);
  return proof;
});
console.log('Capsule verification journey passed. Evidence in ' + output);
