import { VerificationPrecondition } from './preflight/conditions.js';
import { preflight, type VerificationRequest } from './preflight/index.js';
import { retainVerificationReport } from './report/index.js';
import { verifyCapsuleEnvironment } from './runtime/index.js';
import type { VerificationReceipt } from './runtime/types.js';

export interface VerificationResult {
  readonly kind: 'environment-verification';
  readonly verdict: VerificationReceipt['verdict'] | 'invalid';
  readonly sessionId: string | null;
  readonly artifacts: { json: string; html: string } | null;
  readonly diagnostics: readonly string[];
}

export function unavailable(
  verdict: VerificationResult['verdict'],
  code: string,
): VerificationResult {
  return {
    kind: 'environment-verification',
    verdict,
    sessionId: null,
    artifacts: null,
    diagnostics: [code],
  };
}

const ports = { preflight, verify: verifyCapsuleEnvironment, retain: retainVerificationReport };

export async function executeVerification(
  request: VerificationRequest,
  operations = ports,
): Promise<VerificationResult> {
  const controller = new AbortController();
  const interrupt = () => {
    controller.abort();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const input = await operations
      .preflight(request, controller.signal)
      .catch((error: unknown) =>
        error instanceof VerificationPrecondition
          ? error
          : new VerificationPrecondition('invalid', 'invalid-project-document'),
      );
    if (input instanceof VerificationPrecondition) {
      return unavailable(input.verdict, input.code);
    }
    const receipt = await operations.verify(input);
    const { verdict, sessionId, diagnostics } = receipt;
    const artifacts = await operations.retain(request.projectDirectory, receipt).catch(() => null);
    if (!artifacts) {
      return {
        kind: 'environment-verification',
        verdict: verdict === 'failed' ? verdict : 'inconclusive',
        sessionId,
        artifacts,
        diagnostics: [...diagnostics, 'retention-failed'],
      };
    }
    return { kind: 'environment-verification', verdict, sessionId, artifacts, diagnostics };
  } catch {
    return unavailable('inconclusive', 'verification-unavailable');
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
