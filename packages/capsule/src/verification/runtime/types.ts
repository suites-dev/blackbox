import { isDeepStrictEqual } from 'node:util';

import { validateSessionId } from '../../session/validation.js';

export type Acquisition = 'source-changed' | 'started' | 'start-failed' | 'cancelled';
export type Liveness =
  | 'running'
  | 'missing'
  | 'identity-mismatch'
  | 'not-running'
  | 'unhealthy'
  | 'inspection-unavailable'
  | 'timeout'
  | 'not-probed'
  | 'cancelled';
export type Health =
  | 'ready'
  | 'unsafe-endpoint'
  | 'unexpected-status'
  | 'unexpected-body'
  | 'timeout'
  | 'request-failed'
  | 'not-probed'
  | 'cancelled';

type Actual = Acquisition | Liveness | Health;

export interface VerificationCheck {
  readonly participant: string;
  readonly expectation: 'acquired' | 'owned-running' | 'http-ready';
  readonly status: 'passed' | 'failed' | 'unavailable';
  readonly actual: Actual;
}

export interface VerificationIdentity {
  readonly sessionId: string | null;
  readonly checkedAt: string;
  readonly entryId: string;
  readonly participantId: string;
  readonly inventoryDigest: string;
  readonly catalogDigest: string;
  readonly composeDigest: string;
  readonly requirementsDigest: string;
}

export interface VerificationReceipt extends VerificationIdentity {
  readonly schemaVersion: 1;
  readonly kind: 'capsule-environment-verification';
  readonly checks: readonly VerificationCheck[];
  readonly verdict: 'passed' | 'failed' | 'blocked' | 'inconclusive';
  readonly cleanup: 'verified' | 'failed' | 'unavailable' | 'not-started';
  readonly diagnostics: readonly string[];
}

export interface Measurements {
  readonly acquisition: Acquisition;
  readonly liveness: Liveness;
  readonly health: Health;
  readonly cleanup: VerificationReceipt['cleanup'];
}

function status(actual: Actual): VerificationCheck['status'] {
  if (['started', 'running', 'ready'].includes(actual)) {
    return 'passed';
  }
  if (['source-changed', 'inspection-unavailable', 'not-probed', 'cancelled'].includes(actual)) {
    return 'unavailable';
  }
  return 'failed';
}

function verdict(
  checks: readonly VerificationCheck[],
  cleanup: VerificationReceipt['cleanup'],
): VerificationReceipt['verdict'] {
  if (cleanup === 'failed' || checks.some((check) => check.status === 'failed')) {
    return 'failed';
  }
  if (cleanup !== 'verified' || checks.some((check) => check.status === 'unavailable')) {
    return 'inconclusive';
  }
  return 'passed';
}

export function verificationReceipt(
  identity: VerificationIdentity,
  { acquisition, liveness, health, cleanup }: Measurements,
): VerificationReceipt {
  function check(expectation: VerificationCheck['expectation'], actual: Actual): VerificationCheck {
    return { participant: identity.participantId, expectation, status: status(actual), actual };
  }
  const checks = [
    check('acquired', acquisition),
    check('owned-running', liveness),
    check('http-ready', health),
  ];
  const diagnostics = new Set<string>(
    checks.filter((item) => item.status !== 'passed').map((item) => item.actual),
  );
  if (cleanup === 'failed' || cleanup === 'unavailable') {
    diagnostics.add('cleanup-' + cleanup);
  }
  return {
    ...identity,
    kind: 'capsule-environment-verification',
    schemaVersion: 1,
    checks,
    cleanup,
    verdict: verdict(checks, cleanup),
    diagnostics: [...diagnostics],
  };
}

function safeIdentity(receipt: VerificationIdentity): VerificationIdentity {
  const {
    sessionId,
    checkedAt,
    entryId,
    participantId,
    inventoryDigest,
    catalogDigest,
    composeDigest,
    requirementsDigest,
  } = receipt;
  if (sessionId !== null) {
    if (typeof sessionId !== 'string') {
      throw new Error('Invalid session');
    }
    validateSessionId(sessionId);
  }
  const ids = [entryId, participantId];
  const digests = [inventoryDigest, catalogDigest, composeDigest, requirementsDigest];
  if (
    !ids.every((id) => typeof id === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,95}$/u.test(id)) ||
    !digests.every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash)) ||
    typeof checkedAt !== 'string' ||
    new Date(checkedAt).toISOString() !== checkedAt
  ) {
    throw new Error('Invalid receipt identity');
  }
  return {
    sessionId,
    checkedAt,
    entryId,
    participantId,
    inventoryDigest,
    catalogDigest,
    composeDigest,
    requirementsDigest,
  };
}

function consistent(receipt: VerificationReceipt, readings: Measurements): boolean {
  const { acquisition, liveness, health, cleanup } = readings;
  if (
    !['verified', 'failed', 'unavailable', 'not-started'].includes(cleanup) ||
    (receipt.sessionId === null) !== (cleanup === 'not-started')
  ) {
    return false;
  }
  if (acquisition !== 'started' && acquisition !== 'source-changed') {
    return (
      ['start-failed', 'cancelled'].includes(acquisition) &&
      liveness === 'not-probed' &&
      health === 'not-probed'
    );
  }
  return (
    receipt.sessionId !== null &&
    ['verified', 'failed', 'unavailable'].includes(cleanup) &&
    [
      'running',
      'missing',
      'identity-mismatch',
      'not-running',
      'unhealthy',
      'inspection-unavailable',
      'timeout',
      'cancelled',
    ].includes(liveness) &&
    [
      'ready',
      'unsafe-endpoint',
      'unexpected-status',
      'unexpected-body',
      'timeout',
      'request-failed',
      'not-probed',
      'cancelled',
    ].includes(health) &&
    !(liveness === 'running' && health === 'not-probed')
  );
}

/** Reconstruct all verdicts, labels and diagnostics before rendering a retained result. */
export function validateVerificationReceipt(value: unknown): value is VerificationReceipt {
  try {
    const receipt = value as VerificationReceipt;
    const identity = safeIdentity(receipt);
    const readings = {
      acquisition: receipt.checks[0].actual as Acquisition,
      liveness: receipt.checks[1].actual as Liveness,
      health: receipt.checks[2].actual as Health,
      cleanup: receipt.cleanup,
    };
    return (
      consistent(receipt, readings) &&
      isDeepStrictEqual(verificationReceipt(identity, readings), receipt)
    );
  } catch {
    return false;
  }
}
