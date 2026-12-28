// Keep safe evidence even when an assertion fails. Never serialize caught errors,
// CLI streams, unchecked paths or the contents of a rejected artifact.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertRedacted } from './capsule-verify-ownership.mjs';

export function save(directory, name, text) {
  assertRedacted(text);
  writeFileSync(join(directory, name), text, { flag: 'wx', mode: 0o600 });
}

export async function retainAttempt({
  output,
  failures,
  label,
  sessionId,
  read,
  release,
  validate,
}) {
  const directory = join(output, label);
  mkdirSync(directory, { mode: 0o700 });
  const evidence = {};
  const failed = [];
  try {
    release();
  } catch {
    failed.push('cleanup');
  }
  for (const name of [
    'verification.json',
    'verification.html',
    'capsule-report.json',
    'capsule-report.html',
  ]) {
    try {
      const text = await read[name]();
      assertRedacted(text);
      if (name === 'verification.json') {
        const verification = JSON.parse(text);
        assert.equal(verification.kind, 'capsule-environment-verification');
        assert.equal(verification.sessionId, sessionId);
      } else if (name === 'verification.html') {
        assert.ok(text.includes('Operational verification') && text.includes(sessionId));
      } else {
        const embedded = name.endsWith('.json')
          ? text
          : text.match(
              /const capsuleReportData=(\{.*?\});BlackboxReportViews\.capsule\.render/su,
            )?.[1];
        const report = JSON.parse(embedded);
        assert.equal(report.kind, 'capsule-operational-report');
        assert.equal(report.session.sessionId, sessionId);
        if (report.verification) assert.equal(report.verification.sessionId, sessionId);
      }
      save(directory, name, text);
      evidence[name] = text;
    } catch {
      failed.push(name);
    }
  }

  if (!failed.length) {
    try {
      return await validate(evidence);
    } catch {
      failed.push('assertions');
    }
  }
  failures.push({
    label,
    failed,
    retained: Object.keys(evidence),
    released: !failed.includes('cleanup'),
  });
  throw new Error('Verification attempt failed: ' + label + ' (' + failed.join(', ') + ')');
}

export async function publishJourney(output, failures, run) {
  let receipt;
  try {
    receipt = await run();
    assert.equal(failures.length, 0);
  } catch {
    save(
      output,
      'receipt.json',
      JSON.stringify(
        { kind: 'capsule-verification-journey', status: 'failed', failures },
        null,
        2,
      ) + '\n',
    );
    throw new Error('Capsule verification journey failed. See receipt.json');
  }
  save(output, 'receipt.json', JSON.stringify(receipt, null, 2) + '\n');
}
