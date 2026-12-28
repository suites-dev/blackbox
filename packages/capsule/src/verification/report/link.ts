import type { CapsuleReportBody } from '../../reporting/types.js';
import { validateVerificationReceipt } from '../runtime/types.js';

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
    (receipt.verdict === 'passed' && (lifecycle.kind !== 'stopped' || cleanup.kind !== 'complete'))
  ) {
    throw new Error('Verification conflicts with the retained Capsule session.');
  }
}
