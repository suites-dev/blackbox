import { mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { retainedRecord } from '../../persistence/testing/record.fixture.js';
import { admitCapsuleRecord } from '../../records.js';
import { renderCapsuleHtml } from '../../reporting/html.js';
import { capsuleVerificationSchema } from '../../schema/artifact-schemas.js';
import { report } from '../../schema/report.fixture.js';
import { verificationReceipt, type Measurements } from '../runtime/types.js';
import { readVerificationReport, retainVerificationReport } from './index.js';

const validate = new Ajv2020({ strict: true }).compile(capsuleVerificationSchema);
const hash = 'a'.repeat(64);
const measurements = {
  acquisition: 'started',
  liveness: 'running',
  health: 'ready',
  cleanup: 'verified',
} satisfies Measurements;
const identity = {
  sessionId: 'quiet-river-ada',
  checkedAt: '2026-10-12T17:03:02.001Z',
  entryId: 'orders',
  participantId: 'bb.orders',
  inventoryDigest: hash,
  catalogDigest: hash,
  composeDigest: hash,
  requirementsDigest: hash,
};
const receipt = verificationReceipt(identity, measurements);
function stopped(projectDirectory: string) {
  return {
    ...retainedRecord(projectDirectory),
    state: 'stopped' as const,
    cleanup: { kind: 'complete' as const },
  };
}
describe('retained environment verification', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'verification-'));
    await admitCapsuleRecord({ projectDirectory: root, record: stopped(root) });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('keeps a legacy session without checks and links only the current receipt to the portable snapshot', async () => {
    expect(await readVerificationReport(root, stopped(root))).toBeUndefined();
    const paths = await retainVerificationReport(root, receipt);
    const bytes = await readFile(paths.json, 'utf8');
    expect(JSON.parse(bytes)).toEqual(receipt);
    expect(validate(JSON.parse(bytes))).toBe(true);
    const verification = await readVerificationReport(root, stopped(root));
    expect(verification).toEqual(receipt);
    const page = renderCapsuleHtml({ report: { ...report(), verification } });
    expect(page).toContain('"participantId":"bb.orders"');
    expect(page).not.toContain(root);
    await expect(retainVerificationReport(root, receipt)).rejects.toThrow();
    expect(await readFile(paths.json, 'utf8')).toBe(bytes);
  });
});
describe('verification report integrity', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'verification-'));
    await admitCapsuleRecord({ projectDirectory: root, record: stopped(root) });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  it.each([
    ['unexpected-body', 'verified', 'failed'],
    ['ready', 'failed', 'failed'],
    ['ready', 'unavailable', 'inconclusive'],
  ] as const)(
    'shows actual %s and cleanup %s without overstating the result',
    async (health, cleanup, verdict) => {
      const input = verificationReceipt(identity, { ...measurements, health, cleanup });
      const paths = await retainVerificationReport(root, input);
      const html = await readFile(paths.html, 'utf8');
      expect(html).toContain('Operational verification · ' + verdict);
      for (const expected of [
        'bb.orders',
        identity.checkedAt,
        'HTTP 200',
        health,
        'Cleanup: ' + cleanup,
        'remain unverified',
      ]) {
        expect(html).toContain(expected);
      }
      expect(JSON.parse(await readFile(paths.json, 'utf8'))).toMatchObject({ verdict, cleanup });
    },
  );
  it('rejects foreign, stale, unsafe and contradictory receipts before publication', async () => {
    for (const forged of [
      { ...receipt, entryId: 'foreign' },
      { ...receipt, checkedAt: '2000-01-01T00:00:00.000Z' },
      { ...receipt, cleanup: 'failed' as const },
      { ...receipt, diagnostics: ['Bearer hidden-fixture'] },
    ]) {
      await expect(retainVerificationReport(root, forged)).rejects.toThrow();
    }
    const paths = await retainVerificationReport(root, receipt);
    await writeFile(paths.json, JSON.stringify({ ...receipt, sessionId: 'bright-tree-ada' }));
    await expect(readVerificationReport(root, stopped(root))).rejects.toThrow(
      /Invalid retained verification/,
    );
    await unlink(paths.json);
    await symlink(paths.html, paths.json);
    await expect(readVerificationReport(root, stopped(root))).rejects.toThrow(/Cannot open/);
  });
  it('does not attach an interrupted pre-admission result to an existing session', async () => {
    const cancelled = verificationReceipt(
      { ...identity, sessionId: null },
      {
        acquisition: 'cancelled',
        liveness: 'not-probed',
        health: 'not-probed',
        cleanup: 'not-started',
      },
    );
    const paths = await retainVerificationReport(root, cancelled);
    expect(await readFile(paths.html, 'utf8')).toContain('not admitted');
    expect(await readVerificationReport(root, stopped(root))).toBeUndefined();
  });
  it('prevents an imported success from overriding failed cleanup or injecting diagnostics', () => {
    expect(() =>
      renderCapsuleHtml({
        report: { ...report(), verification: receipt, cleanup: { kind: 'not-attempted' } },
      }),
    ).toThrow();
    expect(() =>
      renderCapsuleHtml({
        report: { ...report(), verification: { ...receipt, diagnostics: ['</script>'] } },
      }),
    ).toThrow();
    expect(validate({ ...receipt, cleanup: 'failed' as const })).toBe(false);
  });
});

it('rejects verified cleanup for a failed probe when the linked session is active or cleanup is incomplete', async () => {
  const verification = verificationReceipt(identity, {
    ...measurements,
    health: 'unexpected-body',
  });
  const root = await mkdtemp(join(tmpdir(), 'verification-cleanup-'));
  try {
    const active = retainedRecord(root);
    await admitCapsuleRecord({ projectDirectory: root, record: active });
    await expect(retainVerificationReport(root, verification)).rejects.toThrow(/conflicts/);
    const body = { ...report(), verification };
    expect(() =>
      renderCapsuleHtml({
        report: { ...body, lifecycle: { kind: 'running', retainedState: 'running' } },
      }),
    ).toThrow(/conflicts/);
    expect(() =>
      renderCapsuleHtml({ report: { ...body, cleanup: { kind: 'not-attempted' } } }),
    ).toThrow(/conflicts/);
    expect(() => renderCapsuleHtml({ report: body })).not.toThrow();
    const startup = verificationReceipt(identity, {
      ...measurements,
      acquisition: 'start-failed',
      liveness: 'not-probed',
      health: 'not-probed',
    });
    expect(() =>
      renderCapsuleHtml({
        report: {
          ...body,
          verification: startup,
          lifecycle: { kind: 'failed', retainedState: 'start-failed' },
        },
      }),
    ).not.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
