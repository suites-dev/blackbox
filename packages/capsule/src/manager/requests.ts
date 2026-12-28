import { unlink } from 'node:fs/promises';
import type { Socket } from 'node:net';

import { readManagerFrames, sendResponse } from '../ipc/server.js';
import type {
  CapsuleManagerBootstrap,
  CapsuleManagerClientFrame,
  CapsuleManagerControlFrame,
  CapsuleManagerRequest,
} from '../protocol.js';
import type { CapsuleProgressEmission } from '../progress/store.js';
import { recordedError } from '../persistence/recorded-error.js';
import { runMockRequest } from './mocks/request.js';
import { observeMocks, sampleMocks } from './mocks/observation.js';
import { handleExec } from './exec-request.js';
import { ManagerExecutionCoordinator } from './transport/execution.js';
import { emitProgress } from './progress.js';
import { persist, transition, type RunningManager } from './runtime.js';

function assertNever(value: never): never {
  throw new Error(`Unhandled Capsule request: ${JSON.stringify(value)}`);
}

function isControl(frame: CapsuleManagerClientFrame): frame is CapsuleManagerControlFrame {
  return frame.kind.startsWith('exec-') && frame.kind !== 'exec-request';
}

/** Records a stop step in progress. Stopping never fails because its record could not be written. */
async function recordStop(
  bootstrap: CapsuleManagerBootstrap,
  event: Extract<
    CapsuleProgressEmission,
    { readonly kind: 'capsule-stop-requested' | 'capsule-stopped' | 'capsule-stop-failed' }
  >,
): Promise<void> {
  await emitProgress(bootstrap, event).catch(() => undefined);
}

async function handleStop(input: {
  readonly socket: Socket;
  readonly request: Extract<CapsuleManagerRequest, { readonly kind: 'stop-request' }>;
  readonly bootstrap: CapsuleManagerBootstrap;
  readonly manager: RunningManager;
}): Promise<void> {
  const mocks = await sampleMocks(input.manager);
  input.manager.record = await persist(
    input.bootstrap.projectDirectory,
    transition(input.manager.record, 'stopping', mocks !== null ? { mocks } : {}),
  );
  await recordStop(input.bootstrap, {
    kind: 'capsule-stop-requested',
    sessionId: input.bootstrap.sessionId,
    reason: input.request.reason,
  });
  try {
    await input.manager.sandbox.stop({ reason: input.request.reason });
  } catch (error) {
    await recordStop(input.bootstrap, {
      kind: 'capsule-stop-failed',
      sessionId: input.bootstrap.sessionId,
      error: recordedError(error),
    });
    try {
      input.manager.record = await persist(
        input.bootstrap.projectDirectory,
        transition(input.manager.record, 'stop-failed', {
          cleanup: { kind: 'failed', error: recordedError(error) },
          failure: { kind: 'recorded', error: recordedError(error) },
        }),
      );
    } finally {
      // The sandbox never repeats a failed cleanup, so this manager has nothing
      // left to serve. Closing lets it exit (and Ryuk with it); the next `down`
      // finds it gone and finishes the cleanup through sandbox recovery.
      await closeManager(input.manager);
    }
    throw error;
  }
  input.manager.record = await persist(
    input.bootstrap.projectDirectory,
    transition(input.manager.record, 'stopped', { cleanup: { kind: 'complete' } }),
  );
  await recordStop(input.bootstrap, {
    kind: 'capsule-stopped',
    sessionId: input.bootstrap.sessionId,
    cleanup: 'complete',
  });
  try {
    await sendResponse(input.socket, {
      kind: 'stop-response',
      requestId: input.request.requestId,
      cleanup: 'complete',
    });
  } finally {
    await closeManager(input.manager);
  }
}

/** Stops accepting requests; the process exits once in-flight work settles. */
async function closeManager(manager: RunningManager): Promise<void> {
  manager.server.close();
  await unlink(manager.record.socketPath).catch(() => undefined);
}

interface AdmittedConnection {
  readonly socket: Socket;
  readonly frames: AsyncGenerator<CapsuleManagerClientFrame>;
  readonly request: CapsuleManagerRequest;
}

async function admitConnection(socket: Socket): Promise<AdmittedConnection> {
  const frames = readManagerFrames(socket);
  const first = await frames.next();
  if (first.done || isControl(first.value)) {
    throw new Error('Capsule manager connection must start with a request');
  }
  return { socket, frames, request: first.value };
}

async function executeRequest(input: {
  readonly connection: AdmittedConnection;
  readonly bootstrap: CapsuleManagerBootstrap;
  readonly manager: RunningManager;
  readonly executions: ManagerExecutionCoordinator;
}): Promise<void> {
  const { socket, request, frames } = input.connection;
  try {
    switch (request.kind) {
      case 'exec-request':
      case 'interactive-exec-request': {
        const execution = input.executions.begin({ socket, request, frames });
        try {
          await handleExec({
            socket,
            request,
            bootstrap: input.bootstrap,
            manager: input.manager,
            interaction: execution.interaction,
            sampleDependencies: () => observeMocks(input.manager, input.bootstrap.projectDirectory),
          });
        } finally {
          execution.release();
        }
        break;
      }
      case 'mock-request': {
        const result = await runMockRequest(
          input.manager,
          input.bootstrap.projectDirectory,
          request,
        );
        await sendResponse(socket, { kind: 'mock-response', requestId: request.requestId, result });
        break;
      }
      case 'stop-request':
        await handleStop({ socket, request, bootstrap: input.bootstrap, manager: input.manager });
        break;
      case 'manager-identity-request': {
        const ownership = input.manager.record.manager;
        if (ownership.kind !== 'started' || ownership.identity.kind !== 'socket-instance') {
          throw new Error('Capsule manager process identity is unavailable');
        }
        await sendResponse(socket, {
          kind: 'manager-identity-response',
          requestId: request.requestId,
          instanceId: ownership.identity.instanceId,
        });
        break;
      }
      default:
        assertNever(request);
    }
  } catch (error) {
    await sendResponse(socket, {
      kind: 'manager-error-response',
      requestId: request.requestId,
      error: recordedError(error),
    }).catch(() => undefined);
  }
}

export function serveManager(bootstrap: CapsuleManagerBootstrap, manager: RunningManager): void {
  let tail = Promise.resolve();
  const executions = new ManagerExecutionCoordinator();
  manager.server.on('connection', (socket) => {
    void admitConnection(socket)
      .then((connection) => {
        if (connection.request.kind === 'stop-request') {
          executions.requestStop();
        }
        tail = tail.then(() => executeRequest({ connection, bootstrap, manager, executions }));
        void tail.catch(() => undefined);
      })
      .catch(async (error: unknown) => {
        await sendResponse(socket, {
          kind: 'manager-error-response',
          requestId: 'unknown',
          error: recordedError(error),
        }).catch(() => undefined);
      });
  });
}
