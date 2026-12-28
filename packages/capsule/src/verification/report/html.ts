import { escapeHtml } from '../../reporting/html/format.js';
import type { VerificationCheck, VerificationReceipt } from '../runtime/types.js';

const expectation = {
  acquired: 'Capsule starts the selected service',
  'owned-running': 'The same owned container remains running through the liveness window',
  'http-ready': 'HTTP 200 and the declared JSON status match',
};

const advice = {
  started: 'Startup completed.',
  'source-changed': 'Source files changed during verification. Recheck the inventory and retry.',
  'start-failed': 'Inspect startup diagnostics and the selected Compose service.',
  running: 'Ownership and liveness checks succeeded.',
  missing: 'Inspect container exit and removal events.',
  'identity-mismatch': 'Check session ownership before taking any action.',
  'not-running': 'Inspect the exit code and startup command.',
  unhealthy: 'Inspect the container health check.',
  'inspection-unavailable': 'Restore access to the local container engine and retry.',
  ready: 'The response matched the declared readiness contract.',
  'unsafe-endpoint': 'Check the mapped loopback endpoint. No unsafe target is permitted.',
  'unexpected-status': 'Compare the health route with the expected HTTP status.',
  'unexpected-body': 'Check the declared JSON status against the health handler.',
  timeout: 'Check the readiness budget and service startup time.',
  'request-failed': 'Check connectivity and the health listener.',
  'not-probed': 'Resolve the earlier prerequisite before retrying.',
  cancelled: 'Verification was interrupted. Check cleanup before retrying.',
};

function row(check: VerificationCheck): string {
  return `<tr><th scope="row">${escapeHtml(check.participant)}</th><td>${expectation[check.expectation]}</td>
<td>${check.actual}</td><td>${check.status}</td><td>${advice[check.actual]}</td></tr>`;
}

export function verificationHtml(receipt: VerificationReceipt): string {
  const title = 'Operational verification · ' + receipt.verdict;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${title}</title><style>
body{font:1rem/1.55 system-ui;color:#14243c;margin:4vw auto;padding:0 4vw;max-width:68rem}
table{border-collapse:collapse;width:100%}th,td{padding:.75rem;text-align:left;border-bottom:1px solid #ccd4dd}
thead{background:#edf3f9}section{overflow:auto}code{overflow-wrap:anywhere}h1{line-height:1.2}
</style></head><body><main>
<h1>${title}</h1>
<p>${escapeHtml(receipt.entryId)} · Session ${escapeHtml(receipt.sessionId ?? 'not admitted')} · <time>${escapeHtml(receipt.checkedAt)}</time></p>
<p><strong>Cleanup: ${receipt.cleanup}</strong>. ${receipt.cleanup === 'verified' ? 'Scoped resource removal was verified.' : receipt.cleanup === 'not-started' ? 'No session was admitted.' : 'Check for remaining session resources before retrying.'}</p>
<section><h2>Participant checks</h2><table><thead><tr><th>Participant</th><th>Expectation</th><th>Actual</th><th>Status</th><th>Guidance</th></tr></thead>
<tbody>${receipt.checks.map(row).join('')}</tbody></table></section>
<p>Scope is limited to the listed checks at the recorded time. Business behavior, external dependencies and later availability remain unverified.</p>
<details><summary>Input fingerprints · SHA-256</summary>
${Object.entries({
  Inventory: receipt.inventoryDigest,
  Catalog: receipt.catalogDigest,
  Compose: receipt.composeDigest,
  Requirements: receipt.requirementsDigest,
})
  .map(([name, digest]) => `<p>${name} <code>${digest}</code></p>`)
  .join('')}
</details></main></body></html>\n`;
}
