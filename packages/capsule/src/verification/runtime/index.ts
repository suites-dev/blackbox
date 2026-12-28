import { readRuntimeActivationAdapters } from '@suites/blackbox-cli-contract';
import { isRuntimeActivationAdapter } from '@suites/blackbox-instrumentation';
import { composeProjectName, inspectComposeProject } from '@suites/blackbox-sandbox';

import {
  readCapsuleRecord,
  type CapsuleSessionRecord,
  type CapsuleSessionSelector,
} from '../../records.js';
import { stopCapsule } from '../../session/operations.js';
import { startCapsule, UNADMITTED_SESSION } from '../../session/start.js';
import { validateSessionId } from '../../session/validation.js';
import type { VerificationInput } from '../plan.js';
import { probeHealth } from './health.js';
import { snapshot, verifyParticipant, type Started } from './participants.js';
import { verificationReceipt, type Measurements, type VerificationReceipt } from './types.js';

const ports = {
  start: startCapsule,
  stop: stopCapsule,
  read: readCapsuleRecord,
  inspect: inspectComposeProject,
};
type State = Pick<
  CapsuleSessionRecord,
  'sessionId' | 'executionId' | 'system' | 'cleanup' | 'state'
>;
type Runtime = Omit<typeof ports, 'read'> & {
  read: (selector: CapsuleSessionSelector) => Promise<State>;
};
type Checks = Pick<Measurements, 'liveness' | 'health'>;

async function measure(
  input: VerificationInput,
  started: Started,
  runtime: Runtime,
): Promise<Checks> {
  const liveness = await verifyParticipant(
    input,
    started,
    runtime.inspect,
    input.requirements.livenessMs,
  );
  if (liveness !== 'running') {
    return { liveness, health: 'not-probed' };
  }
  const health = await probeHealth(started.entrypoint, input.requirements.health, input.signal);
  return { liveness: await verifyParticipant(input, started, runtime.inspect, 0), health };
}

function cleanupResult(
  record: State,
  stopped: boolean,
  empty: boolean | null,
): VerificationReceipt['cleanup'] {
  if (record.cleanup.kind === 'failed' || !stopped || empty === false) {
    return 'failed';
  }
  if (
    record.cleanup.kind !== 'complete' ||
    empty === null ||
    !['stopped', 'start-failed'].includes(record.state)
  ) {
    return 'unavailable';
  }
  return 'verified';
}

interface Attempt {
  readonly sessionId: string;
  readonly started: Started | null;
  readonly checks: Checks;
}

async function release(
  input: VerificationInput,
  { sessionId, started, checks }: Attempt,
  runtime: Runtime,
): Promise<VerificationReceipt['cleanup']> {
  const selector = { projectDirectory: input.projectDirectory, sessionId };
  const passed = checks.liveness === 'running' && checks.health === 'ready';
  const result = await runtime
    .stop({
      ...selector,
      reason: input.signal.aborted ? 'cancelled' : passed ? 'completed' : 'failed',
    })
    .catch(() => null);
  try {
    const record = await runtime.read(selector);
    if (record.sessionId !== sessionId || record.system !== input.requirements.entryId) {
      return 'unavailable';
    }
    const projectName = composeProjectName({ sandboxId: record.executionId });
    if (started !== null && started.composeProject !== projectName) {
      return 'unavailable';
    }
    // A cancelled caller must not cancel teardown or its independent observation.
    const observed = await snapshot(
      runtime.inspect,
      projectName,
      5000,
      new AbortController().signal,
    );
    const stopped =
      started === null ||
      (result !== null && result.kind === 'capsule-stopped' && result.sessionId === sessionId);
    return cleanupResult(
      record,
      stopped,
      observed === null
        ? null
        : observed.containers.length === 0 && observed.resources.length === 0,
    );
  } catch {
    return 'unavailable';
  }
}

async function acquire(input: VerificationInput, runtime: Runtime) {
  const result = await runtime.start(
    {
      projectDirectory: input.projectDirectory,
      systemId: input.requirements.entryId,
      title: 'Operational verification',
      description: { kind: 'omitted' },
      environment: input.environment,
      runtimeActivationAdapters: readRuntimeActivationAdapters(isRuntimeActivationAdapter),
      progress: { kind: 'silent' },
    },
    true,
  );
  if (result.sessionId === UNADMITTED_SESSION) {
    return { sessionId: null, started: null };
  }
  validateSessionId(result.sessionId);
  return {
    sessionId: result.sessionId,
    started: result.kind === 'capsule-started' ? result : null,
  };
}

function initialChecks(): Checks {
  return { liveness: 'not-probed', health: 'not-probed' };
}

export async function verifyCapsuleEnvironment(
  input: VerificationInput,
  runtime: Runtime = ports,
): Promise<VerificationReceipt> {
  const { requirementsDigest, requirements, signal } = input;
  const { entryId, participantId, inventoryDigest, catalogDigest, composeDigest } = requirements;
  let sessionId: string | null = null;
  let started: Started | null = null;
  let cleanup: VerificationReceipt['cleanup'] = 'not-started';
  let checks: Checks = initialChecks();
  try {
    if (!signal.aborted) {
      ({ sessionId, started } = await acquire(input, runtime));
      if (started !== null) {
        checks = await measure(input, started, runtime);
      }
    }
  } catch {
    if (started !== null) {
      checks = { liveness: 'inspection-unavailable', health: 'not-probed' };
    }
  } finally {
    if (sessionId !== null) {
      cleanup = await release(input, { sessionId, started, checks }, runtime);
    }
  }
  const current = started !== null && (await input.isCurrent().catch(() => false));
  if (
    started !== null &&
    signal.aborted &&
    checks.health === 'ready' &&
    checks.liveness === 'running'
  ) {
    checks = { liveness: 'cancelled', health: checks.health };
  }
  return verificationReceipt(
    {
      sessionId,
      checkedAt: new Date().toISOString(),
      entryId,
      participantId,
      inventoryDigest,
      catalogDigest,
      composeDigest,
      requirementsDigest,
    },
    {
      acquisition:
        started !== null
          ? current
            ? 'started'
            : 'source-changed'
          : signal.aborted
            ? 'cancelled'
            : 'start-failed',
      ...checks,
      cleanup,
    },
  );
}
