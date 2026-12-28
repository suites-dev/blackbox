import { randomUUID } from 'node:crypto';

import { normalizeCapsuleActivityName } from '../execution/activity-name.js';
import { managerInteractiveRequest, managerRequest } from '../ipc/client.js';
import { readCapsuleProgress } from '../progress/store.js';
import { readVerificationReport } from '../verification/report/index.js';
import { projectCapsuleReport } from '../reporting/document.js';
import { redactStandaloneError } from '../reporting/redaction.js';
import type { CapsuleReportArtifact, CapsuleReportResult } from '../reporting/types.js';
import { readCapsuleActivities } from '../records.js';
import { readCapsuleReportObservations } from './observations.js';
import { retryManagerFailedCleanup } from './recovery/sandbox-cleanup.js';
import type {
  CapsuleExecInput,
  CapsuleExecResult,
  CapsuleInteractiveExecInput,
  CapsuleReportInput,
  CapsuleStopInput,
  CapsuleStopResult,
} from '../model/operations.js';
import {
  canonicalProjectDirectory,
  capsuleFailure,
  isFailure,
  readRecordOrNotFound,
  validateSessionId,
} from './validation.js';

function assertNever(value: never): never {
  throw new Error(`Unhandled Capsule response: ${JSON.stringify(value)}`);
}

function execResult(
  response: Awaited<ReturnType<typeof managerRequest>>,
  sessionId: string,
): CapsuleExecResult {
  switch (response.kind) {
    case 'exec-response':
      return {
        kind: 'capsule-exec-completed',
        activityId: response.activityId,
        outcome: response.outcome,
      };
    case 'manager-error-response':
      return {
        kind: 'capsule-operation-failed',
        operation: 'exec',
        sessionId,
        error: response.error,
      };
    case 'mock-response':
    case 'stop-response':
      throw new Error('Capsule manager returned a stop response for exec');
    default:
      return assertNever(response);
  }
}

export async function execCapsule(input: CapsuleExecInput): Promise<CapsuleExecResult> {
  try {
    validateSessionId(input.sessionId);
    const projectDirectory = await canonicalProjectDirectory(input.projectDirectory);
    const record = await readRecordOrNotFound({ projectDirectory, sessionId: input.sessionId });
    if (isFailure(record)) {
      return record;
    }
    if (record.state !== 'running') {
      return {
        kind: 'capsule-invalid-state',
        sessionId: input.sessionId,
        state: record.state,
        message: `Cannot execute against Capsule in ${record.state} state`,
      };
    }
    const response = await managerRequest({
      socketPath: record.socketPath,
      request: {
        kind: 'exec-request',
        requestId: randomUUID(),
        name: normalizeCapsuleActivityName(input.name),
        purpose: input.purpose,
        target: input.target,
      },
    });
    return execResult(response, input.sessionId);
  } catch (error) {
    return capsuleFailure({ operation: 'exec', sessionId: input.sessionId, error });
  }
}

export async function execCapsuleInteractive(
  input: CapsuleInteractiveExecInput,
): Promise<CapsuleExecResult> {
  try {
    validateSessionId(input.sessionId);
    const projectDirectory = await canonicalProjectDirectory(input.projectDirectory);
    const record = await readRecordOrNotFound({ projectDirectory, sessionId: input.sessionId });
    if (isFailure(record)) {
      return record;
    }
    if (record.state !== 'running') {
      return {
        kind: 'capsule-invalid-state',
        sessionId: input.sessionId,
        state: record.state,
        message: `Cannot execute against Capsule in ${record.state} state`,
      };
    }
    const response = await managerInteractiveRequest({
      socketPath: record.socketPath,
      request: {
        kind: 'interactive-exec-request',
        requestId: randomUUID(),
        name: normalizeCapsuleActivityName(input.name),
        purpose: input.purpose,
        target: input.target,
        terminal: input.terminal,
      },
      controls: input.controls,
      onEvent: input.onEvent,
    });
    return execResult(response, input.sessionId);
  } catch (error) {
    return capsuleFailure({ operation: 'exec', sessionId: input.sessionId, error });
  }
}

export async function stopCapsule(input: CapsuleStopInput): Promise<CapsuleStopResult> {
  try {
    validateSessionId(input.sessionId);
    const projectDirectory = await canonicalProjectDirectory(input.projectDirectory);
    let record = await readRecordOrNotFound({ projectDirectory, sessionId: input.sessionId });
    if (isFailure(record)) {
      return record;
    }
    if (record.state === 'stopped') {
      return {
        kind: 'capsule-stopped',
        sessionId: input.sessionId,
        cleanup: 'complete',
        alreadyStopped: true,
      };
    }
    if (record.state === 'manager-failed') {
      record = await retryManagerFailedCleanup({ projectDirectory, sessionId: input.sessionId });
      if (record.cleanup.kind === 'complete') {
        return {
          kind: 'capsule-stopped',
          sessionId: input.sessionId,
          cleanup: 'complete',
          alreadyStopped: true,
        };
      }
      return {
        kind: 'capsule-operation-failed',
        operation: 'stop',
        sessionId: input.sessionId,
        error:
          record.cleanup.kind === 'failed'
            ? record.cleanup.error
            : {
                name: 'CapsuleCleanupUnavailable',
                message: 'Capsule cleanup did not reach a terminal result',
              },
      };
    }
    if (record.state !== 'running' && record.state !== 'stop-failed') {
      return {
        kind: 'capsule-invalid-state',
        sessionId: input.sessionId,
        state: record.state,
        message: `Cannot stop Capsule in ${record.state} state`,
      };
    }
    const response = await managerRequest({
      socketPath: record.socketPath,
      request: { kind: 'stop-request', requestId: randomUUID(), reason: input.reason },
    });
    switch (response.kind) {
      case 'stop-response':
        return {
          kind: 'capsule-stopped',
          sessionId: input.sessionId,
          cleanup: response.cleanup,
          alreadyStopped: false,
        };
      case 'manager-error-response':
        return {
          kind: 'capsule-operation-failed',
          operation: 'stop',
          sessionId: input.sessionId,
          error: response.error,
        };
      case 'mock-response':
      case 'exec-response':
        throw new Error('Capsule manager returned an exec response for stop');
      default:
        return assertNever(response);
    }
  } catch (error) {
    return capsuleFailure({ operation: 'stop', sessionId: input.sessionId, error });
  }
}

export async function reportCapsule(input: CapsuleReportInput): Promise<CapsuleReportResult> {
  let artifact: CapsuleReportArtifact = 'session';
  try {
    validateSessionId(input.sessionId);
    const projectDirectory = await canonicalProjectDirectory(input.projectDirectory);
    const record = await readRecordOrNotFound({ projectDirectory, sessionId: input.sessionId });
    if (isFailure(record)) {
      return record;
    }
    artifact = 'activities';
    const activities = await readCapsuleActivities({
      projectDirectory,
      sessionId: input.sessionId,
    });
    artifact = 'progress';
    const progress = await readCapsuleProgress({ projectDirectory, sessionId: input.sessionId });
    artifact = 'observations';
    const retained = await readCapsuleReportObservations({
      projectDirectory,
      record,
      activities,
    });
    const observations = retained.observations;
    artifact = 'verification';
    const verification = await readVerificationReport(projectDirectory, record);
    return {
      kind: 'capsule-report',
      document: projectCapsuleReport({
        ...(verification && { verification }),
        generatedAt: new Date().toISOString(),
        record,
        activities,
        progress,
        observations,
        traceObservations: retained.traceObservations,
        activityObservations: retained.activityObservations,
      }),
    };
  } catch (error) {
    return {
      kind: 'capsule-report-artifact-failed',
      sessionId: input.sessionId,
      artifact,
      error: redactStandaloneError(error),
    };
  }
}
