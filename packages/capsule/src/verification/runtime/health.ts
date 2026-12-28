import { localReadinessUrl, READINESS_USER_AGENT } from '../../execution/commands.js';
import type { CapsuleEntrypoint } from '../../model/environment.js';
import type { VerificationRequirements } from '../plan.js';
import type { Health } from './types.js';

type Contract = VerificationRequirements['health'];
const MAX_BYTES = 4096;

// A single string-valued member. JSON.parse alone silently accepts duplicate status keys.
function matches(bytes: Uint8Array, expected: string): boolean {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!/^\s*\{\s*"status"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}\s*$/u.test(text)) {
      return false;
    }
    const value: unknown = JSON.parse(text);
    return (
      typeof value === 'object' && value !== null && 'status' in value && value.status === expected
    );
  } catch {
    return false;
  }
}

async function inspectResponse(response: Response, contract: Contract): Promise<Health> {
  if (response.status !== contract.expect.httpStatus) {
    return 'unexpected-status';
  }
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json' || response.body === null) {
    return 'unexpected-body';
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return matches(bytes.subarray(0, size), contract.expect.json.status)
          ? 'ready'
          : 'unexpected-body';
      }
      if (size + value.byteLength > MAX_BYTES) {
        return 'unexpected-body';
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

export async function probeHealth(
  entrypoint: CapsuleEntrypoint,
  contract: Contract,
  signal: AbortSignal,
): Promise<Health> {
  let url: URL;
  try {
    url = localReadinessUrl(entrypoint, contract.path);
  } catch {
    return 'unsafe-endpoint';
  }
  const deadline = performance.now() + contract.timeoutMs;
  const timeout = AbortSignal.timeout(contract.timeoutMs);
  const abort = AbortSignal.any([signal, timeout]);
  let result: Health;
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: abort,
      credentials: 'omit',
      headers: { 'user-agent': READINESS_USER_AGENT, 'accept-encoding': 'identity' },
    });
    try {
      result = await inspectResponse(response, contract);
    } finally {
      if (response.body !== null) {
        await response.body.cancel();
      }
    }
  } catch {
    result = 'request-failed';
  }
  if (signal.aborted) {
    return 'cancelled';
  }
  return timeout.aborted || performance.now() >= deadline ? 'timeout' : result;
}
