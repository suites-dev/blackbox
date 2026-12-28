import type { CapsuleReportBody } from '../../reporting/types.js';
import { validateVerificationReceipt, type VerificationReceipt } from '../runtime/types.js';

// A failed HTTP probe can still have verified cleanup. Check the cleanup claim
// independently of the probe verdict against the session's actual terminal state.
export function cleanupAgrees(
  receipt: VerificationReceipt,
  state: CapsuleReportBody['lifecycle']['retainedState'],
  cleanup: CapsuleReportBody['cleanup']['kind'],
): boolean {
  if (receipt.cleanup !== 'verified') {
    return true;
  }
  const failedStart =
    state === 'start-failed' && ['start-failed', 'cancelled'].includes(receipt.checks[0].actual);
  return cleanup === 'complete' && (state === 'stopped' || failedStart);
}

/** Validate both live projections and retained documents imported by report exporters. */
export function validateReportLink(
  receipt: unknown,
  session: Pick<CapsuleReportBody['session'], 'sessionId' | 'system' | 'admittedAt'>,
  lifecycle: CapsuleReportBody['lifecycle'],
  cleanup: CapsuleReportBody['cleanup'],
): void {
  if (receipt === undefined) {
    return;
  }
  if (
    !validateVerificationReceipt(receipt) ||
    receipt.sessionId !== session.sessionId ||
    receipt.entryId !== session.system ||
    !(Date.parse(receipt.checkedAt) >= Date.parse(session.admittedAt)) ||
    !cleanupAgrees(receipt, lifecycle.retainedState, cleanup.kind) ||
    (receipt.cleanup === 'verified' &&
      lifecycle.kind !== (lifecycle.retainedState === 'stopped' ? 'stopped' : 'failed'))
  ) {
    throw new Error('Verification conflicts with the retained Capsule session.');
  }
}
