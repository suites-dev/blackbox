import { setTimeout as delay } from 'node:timers/promises';
import type { ComposeObservationSnapshot } from '@suites/blackbox-sandbox';

import type { CapsuleStartResult } from '../../model/operations.js';
import type { VerificationInput } from '../plan.js';
import type { Liveness } from './types.js';

export type Started = Extract<CapsuleStartResult, { kind: 'capsule-started' }>;
export type Inspect = (input: {
  projectName: string;
  timeoutMs: number;
}) => Promise<ComposeObservationSnapshot>;

// Sandbox passes an abort signal to Docker after resolving the runtime.
// Bound client discovery as well and never accept a snapshot arriving late.
export async function snapshot(
  inspect: Inspect,
  projectName: string,
  timeoutMs: number,
  signal: AbortSignal,
) {
  const deadline = performance.now() + timeoutMs;
  const timeout = AbortSignal.timeout(timeoutMs);
  const ended = AbortSignal.any([timeout, signal]);
  if (ended.aborted) {
    return null;
  }
  let onAbort: () => void = () => undefined;
  const promise = new Promise<null>((resolve) => {
    onAbort = () => {
      resolve(null);
    };
  });
  ended.addEventListener('abort', onAbort, { once: true });
  try {
    const result = await Promise.race([inspect({ projectName, timeoutMs }), promise]);
    return signal.aborted || performance.now() >= deadline ? null : result;
  } finally {
    ended.removeEventListener('abort', onAbort);
  }
}

function identity(
  input: VerificationInput,
  start: Started,
  observation: ComposeObservationSnapshot,
): Liveness | 'starting' {
  const [owned] = start.containers;
  if (
    start.system !== input.requirements.entryId ||
    start.containers.length !== 1 ||
    owned.participant !== input.catalogParticipant ||
    owned.service !== input.service ||
    !owned.containerId
  ) {
    return 'identity-mismatch';
  }
  const matches = observation.containers.filter((item) => item.service === input.service);
  const [observed] = matches;
  if (matches.length === 0) {
    return 'missing';
  }
  if (matches.length !== 1 || observed.containerId !== owned.containerId) {
    return 'identity-mismatch';
  }
  if (observed.state !== 'running' || observed.termination.kind !== 'none') {
    return 'not-running';
  }
  if (observed.health === 'starting') {
    return 'starting';
  }
  return observed.health === 'healthy' || observed.health === 'not-configured'
    ? 'running'
    : 'unhealthy';
}

async function sample(
  input: VerificationInput,
  start: Started,
  inspect: Inspect,
): Promise<Liveness | 'starting'> {
  const observation = await snapshot(inspect, start.composeProject, 5000, input.signal);
  if (input.signal.aborted) {
    return 'cancelled';
  }
  return observation === null ? 'timeout' : identity(input, start, observation);
}

export async function verifyParticipant(
  input: VerificationInput,
  start: Started,
  inspect: Inspect,
  durationMs: number,
): Promise<Liveness> {
  const settleBy = performance.now() + 10000;
  let until: number | null = null;
  try {
    for (;;) {
      const status = await sample(input, start, inspect);
      if (status === 'starting') {
        if (until !== null || !durationMs || performance.now() >= settleBy) {
          return 'unhealthy';
        }
        await delay(250, undefined, { signal: input.signal });
        continue;
      }
      if (status !== 'running') {
        return status;
      }
      until ??= performance.now() + durationMs;
      const remaining = until - performance.now();
      if (remaining <= 0) {
        return 'running';
      }
      await delay(Math.min(1000, Math.ceil(remaining)), undefined, { signal: input.signal });
    }
  } catch {
    return input.signal.aborted ? 'cancelled' : 'inspection-unavailable';
  }
}
