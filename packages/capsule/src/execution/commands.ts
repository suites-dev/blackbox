import type { CapsuleEntrypoint } from '../model/environment.js';

export { runHost, runHostWithInteraction, runHostWithRedaction } from './host/process.js';

/** Probes identify themselves, so reports can tell them from application traffic. */
export const READINESS_USER_AGENT = 'blackbox-readiness/1';
/** The wait after a failed probe doubles from 200 ms up to this, so a slow start is not flooded. */
const MAX_READINESS_RETRY_MS = 1_000;

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// Pin localhost to a literal address. Do not delegate it to the system resolver.
export function localReadinessUrl(entrypoint: CapsuleEntrypoint, path: string): URL {
  if (
    entrypoint.protocol !== 'http' ||
    !['localhost', '127.0.0.1'].includes(entrypoint.host) ||
    !Number.isInteger(entrypoint.port) ||
    entrypoint.port < 1 ||
    entrypoint.port > 65535 ||
    entrypoint.url !== `http://${entrypoint.host}:${entrypoint.port}` ||
    !/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/u.test(path)
  ) {
    throw new Error('Verification requires a local HTTP readiness endpoint');
  }
  return new URL(path, `http://127.0.0.1:${entrypoint.port}/`);
}

export async function awaitReadiness(
  input: {
    readonly entrypoint: CapsuleEntrypoint;
    readonly path: string;
    readonly timeoutMs: number;
  },
  localOnly = false,
): Promise<void> {
  const deadline = performance.now() + input.timeoutMs;
  const origin = new URL(input.entrypoint.url);
  const url = localOnly
    ? localReadinessUrl(input.entrypoint, input.path)
    : new URL(input.path, origin);
  if (!localOnly && url.origin !== origin.origin) {
    throw new Error('Readiness endpoint must belong to the acquired entrypoint');
  }
  let lastError = new Error('Readiness endpoint was not attempted');
  let retryMs = 200;
  while (performance.now() < deadline) {
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(
          // Ordinary starts bound each in-flight probe separately from their retry window.
          localOnly ? Math.min(2_000, Math.max(1, Math.ceil(deadline - performance.now()))) : 2_000,
        ),
        headers: { 'user-agent': READINESS_USER_AGENT },
      });
      if (response.body !== null) {
        await response.body.cancel();
      }
      if (response.ok && (!localOnly || performance.now() < deadline)) {
        return;
      }
      lastError = new Error(`Readiness returned HTTP ${response.status}`);
    } catch (error) {
      lastError = asError(error);
    }
    // A timer rounded down to the remaining budget can wake just before expiry.
    // Do not start a final sub-millisecond retry and overwrite the HTTP cause.
    if (performance.now() + retryMs >= deadline) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, retryMs));
    retryMs = Math.min(retryMs * 2, MAX_READINESS_RETRY_MS);
  }
  throw new Error(`Readiness did not succeed within ${input.timeoutMs}ms`, { cause: lastError });
}
