import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { collectSpecs, dockerResources } from './playwright-evidence.mjs';

const root = join(import.meta.dirname, 'test-results');
const report = JSON.parse(await readFile(join(root, 'mocks/results.json'), 'utf8'));
const { recoveries } = JSON.parse(await readFile(join(root, 'recovery.json'), 'utf8'));
const specs = report.suites.flatMap((suite) => collectSpecs(suite));
assert.deepEqual(report.errors, []);
assert.deepEqual(
  specs.map((spec) => spec.title),
  [
    'uses a named payment response once before reset',
    'uses an independent inline payment response',
  ],
);

function attachment(result, name) {
  const matches = result.attachments.filter((entry) => entry.name === name);
  assert.equal(matches.length, 1, name);
  assert.equal(matches[0].contentType, 'application/json');
  return Buffer.from(matches[0].body, 'base64');
}

const empty = { state: 'captured', total: 0, omitted: 0, calls: [] };
const intent = {
  state: 'captured',
  total: 1,
  omitted: 0,
  calls: [{ sequence: 1, method: 'POST', path: '/v1/payment_intents', status: 201, matched: true }],
};
const attempts = [];
for (const [index, spec] of specs.entries()) {
  assert.equal(spec.tests.length, 1);
  assert.equal(spec.tests[0].results.length, 1);
  const [result] = spec.tests[0].results;
  assert.equal(result.status, 'passed');
  assert.equal(result.retry, 0);
  const body = attachment(result, 'blackbox-mock-interactions');
  const evidence = JSON.parse(body);
  const envelope = JSON.parse(attachment(result, 'blackbox-envelope'));
  const { attemptId, executionId, sessionId } = envelope.identity.attempt;
  const digest = 'sha256:' + createHash('sha256').update(body).digest('hex');
  assert.deepEqual(
    envelope.evidence.filter((entry) => entry.kind === 'mock-interactions'),
    [
      {
        kind: 'mock-interactions',
        id: digest,
        bytes: body.length,
        locator: { type: 'attachment', name: 'blackbox-mock-interactions', sequence: 1 },
      },
    ],
  );
  assert.deepEqual(envelope.verification.assertions, []);
  assert.deepEqual(evidence, {
    schemaVersion: 1,
    kind: 'mock-interactions',
    scope: 'sandbox',
    owner: {
      kind: 'acquired',
      sandboxId: attemptId,
      executionId,
      sessionId,
      testId: spec.id,
      retry: 0,
      catalogEntry: { id: 'subscription-http-mock', kind: 'system' },
    },
    omittedDependencies: 0,
    dependencies: [
      {
        name: 'payment',
        omittedResets: 0,
        uncertainResets: 0,
        beforeReset: index === 0 ? [intent] : [],
        final: index === 0 ? empty : intent,
      },
    ],
  });
  const matches = recoveries.filter((item) => item.sandboxId === attemptId);
  assert.equal(matches.length, 1);
  const { reason, record } = matches[0].result;
  assert.equal(reason, 'already-clean');
  assert.equal(record.value.sandboxId, attemptId);
  assert.equal(record.value.state, 'completed');
  assert.equal(record.value.cleanup, 'complete');
  const { projectName } = record.value;
  assert.deepEqual(await dockerResources(projectName), []);
  attempts.push({ attemptId, executionId, sessionId, projectName, digest });
}
for (const field of ['attemptId', 'executionId', 'sessionId', 'projectName']) {
  assert.equal(new Set(attempts.map((attempt) => attempt[field])).size, 2);
}
process.stdout.write(JSON.stringify({ kind: 'playwright-mock-interactions', attempts }, null, 2));
