import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { publishJourney, retainAttempt } from './capsule-verify-evidence.mjs';

function fixture(t) {
  const output = mkdtempSync(join(tmpdir(), 'verify-evidence-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const label = 'wrong-body';
  const sessionId = 'red-blue-green';
  const verification = {
    kind: 'capsule-environment-verification',
    sessionId,
    actual: 'unexpected-status',
  };
  const report = JSON.stringify({
    kind: 'capsule-operational-report',
    session: { sessionId },
    verification,
  });
  const read = {
    'verification.json': () => JSON.stringify(verification),
    'verification.html': () => 'Operational verification ' + sessionId,
    'capsule-report.json': () => report,
    'capsule-report.html': () =>
      'const capsuleReportData=' + report + ';BlackboxReportViews.capsule.render()',
  };
  const failures = [];
  const files = () => readdirSync(join(output, label)).sort();
  const receipt = () => JSON.parse(readFileSync(join(output, 'receipt.json'), 'utf8'));
  const run = (validate, release = () => {}) =>
    publishJourney(output, failures, () =>
      retainAttempt({ output, failures, label, sessionId, read, release, validate }),
    );
  return { files, read, output, label, receipt, run };
}

test('retains all four safe attempt files before a wrong-body assertion fails and propagates failure', async (t) => {
  const { run, read, files, output, label, receipt } = fixture(t);
  let atAssertion;
  await assert.rejects(
    run((evidence) => {
      atAssertion = files();
      assert.equal(JSON.parse(evidence['verification.json']).actual, 'unexpected-body');
    }),
    /journey failed/,
  );
  assert.deepEqual(atAssertion, Object.keys(read).sort());
  for (const name of files())
    assert.equal(readFileSync(join(output, label, name), 'utf8'), read[name]());
  assert.deepEqual(receipt(), {
    kind: 'capsule-verification-journey',
    status: 'failed',
    failures: [{ label, failed: ['assertions'], retained: Object.keys(read), released: true }],
  });
});

test('omits leaking, foreign and absent evidence independently and records failed cleanup without raw errors', async (t) => {
  const { run, read, files, receipt } = fixture(t);
  read['verification.html'] = () => 'Operational verification red-blue-green demo-fixture-token';
  read['capsule-report.json'] = () => {
    throw new Error('private command error');
  };
  const snapshot = read['capsule-report.html']();
  read['capsule-report.html'] = () => snapshot.replace('red-blue-green', 'foreign-session');
  let checked = false;
  await assert.rejects(
    run(
      () => {
        checked = true;
      },
      () => {
        throw new Error('private cleanup error');
      },
    ),
    /journey failed/,
  );
  assert.equal(checked, false);
  assert.deepEqual(files(), ['verification.json']);
  assert.deepEqual(receipt().failures, [
    {
      label: 'wrong-body',
      failed: ['cleanup', 'verification.html', 'capsule-report.json', 'capsule-report.html'],
      retained: ['verification.json'],
      released: false,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(receipt()), /private|demo-fixture-token|foreign-session/);
});

test('retains later safe artifacts even if the first receipt is missing', async (t) => {
  const { run, read, files, receipt } = fixture(t);
  read['verification.json'] = () => {
    throw new Error('unavailable');
  };
  await assert.rejects(
    run(() => {}),
    /journey failed/,
  );
  assert.deepEqual(files(), ['capsule-report.html', 'capsule-report.json', 'verification.html']);
  assert.deepEqual(receipt().failures[0].failed, ['verification.json']);
});

test('preserves the successful proof shape and checks release', async (t) => {
  const { run, files, receipt } = fixture(t);
  let released = false;
  const proof = { kind: 'capsule-verification-journey', attempts: [] };
  await run(
    () => proof,
    () => {
      released = true;
    },
  );
  assert.equal(released, true);
  assert.equal(files().length, 4);
  assert.deepEqual(receipt(), proof);
});
