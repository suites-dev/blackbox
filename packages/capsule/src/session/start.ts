import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type { CapsuleManagerBootstrap } from '../protocol.js';
import { appendCapsuleProgress, readCapsuleProgress } from '../progress/store.js';
import { canonicalProjectDirectory, capsuleFailure } from './validation.js';
import {
  admitCapsuleRecord,
  capsuleSocketPath,
  readCapsuleRecord,
  writeCapsuleRecord,
  capsuleSessionDirectory,
  type CapsuleSessionRecord,
} from '../records.js';
import type { CapsuleStartInput, CapsuleStartResult } from '../model/operations.js';
import { generateCapsuleIdentity } from './identity.js';
import { waitForStartup } from './startup/wait-for-startup.js';

export { deliverProgress } from './startup/wait-for-startup.js';

async function launchManager(
  bootstrap: CapsuleManagerBootstrap,
  localOnly: boolean,
): Promise<ChildProcess> {
  const managerPath = fileURLToPath(new URL('../manager-entry.js', import.meta.url));
  const child = spawn(process.execPath, [managerPath], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.stdin.on('error', () => undefined);
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.stdin.end(JSON.stringify({ ...bootstrap, localOnly }), () => {
      child.unref();
      resolve();
    });
  });
  return child;
}

function candidateRecord(input: {
  readonly start: CapsuleStartInput;
  readonly projectDirectory: string;
  readonly identity: ReturnType<typeof generateCapsuleIdentity>;
}): CapsuleSessionRecord {
  const admittedAt = new Date().toISOString();
  const artifactRoot = capsuleSessionDirectory({
    projectDirectory: input.projectDirectory,
    sessionId: input.identity.sessionId,
  });
  return {
    schemaVersion: 1,
    sessionId: input.identity.sessionId,
    executionId: input.identity.executionId,
    system: input.start.systemId,
    title: input.start.title,
    description: input.start.description,
    state: 'admitted',
    revision: 0,
    admittedAt,
    updatedAt: admittedAt,
    manager: { kind: 'not-started' },
    socketPath: capsuleSocketPath({
      projectDirectory: input.projectDirectory,
      sessionId: input.identity.sessionId,
    }),
    entrypoint: { kind: 'unavailable' },
    containers: [],
    cleanup: { kind: 'not-attempted' },
    failure: { kind: 'none' },
    composeProject: { kind: 'unavailable' },
    artifactRoot,
    networks: [],
    volumes: [],
    readiness: { kind: 'unavailable' },
  };
}

export async function reserveCapsuleRecord(input: {
  readonly start: CapsuleStartInput;
  readonly projectDirectory: string;
  readonly generateIdentity: () => ReturnType<typeof generateCapsuleIdentity>;
}): Promise<CapsuleSessionRecord> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = candidateRecord({
      start: input.start,
      projectDirectory: input.projectDirectory,
      identity: input.generateIdentity(),
    });
    try {
      await admitCapsuleRecord({ projectDirectory: input.projectDirectory, record: candidate });
      return candidate;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error;
      }
    }
  }
  throw new Error('Could not reserve a unique Capsule session identity');
}

async function launchAdmitted(
  input: CapsuleStartInput,
  projectDirectory: string,
  record: CapsuleSessionRecord,
  localOnly: boolean,
): Promise<ChildProcess> {
  const sessionId = record.sessionId;
  await appendCapsuleProgress({
    projectDirectory,
    sessionId,
    event: {
      kind: 'session-admitted',
      sessionId,
      system: input.systemId,
      artifactRoot: record.artifactRoot,
      environmentKeys: Object.keys(input.environment).sort(),
    },
  });
  const managerStarting = {
    ...record,
    state: 'manager-starting',
    revision: 1,
    updatedAt: new Date().toISOString(),
  } satisfies CapsuleSessionRecord;
  await writeCapsuleRecord({ projectDirectory, record: managerStarting });
  const manager = await launchManager(
    {
      projectDirectory,
      sessionId,
      executionId: record.executionId,
      systemId: input.systemId,
      environment: { ...input.environment },
      runtimeActivationAdapters: input.runtimeActivationAdapters,
    },
    localOnly,
  );
  await appendCapsuleProgress({
    projectDirectory,
    sessionId,
    event: { kind: 'manager-spawned', sessionId, managerPid: manager.pid ?? -1 },
  });
  return manager;
}

/** Compatibility placeholder for failures before a session record was reserved. */
export const UNADMITTED_SESSION = 'unadmitted-capsule';

export async function startCapsule(
  input: CapsuleStartInput,
  localOnly = false,
): Promise<CapsuleStartResult> {
  let sessionId: string = UNADMITTED_SESSION;
  try {
    const projectDirectory = await canonicalProjectDirectory(input.projectDirectory);
    const record = await reserveCapsuleRecord({
      start: input,
      projectDirectory,
      generateIdentity: generateCapsuleIdentity,
    });
    sessionId = record.sessionId;
    const manager = await launchAdmitted(input, projectDirectory, record, localOnly);
    const started = await waitForStartup(
      { projectDirectory, sessionId, manager, progress: input.progress },
      {
        readProgress: readCapsuleProgress,
        readRecord: readCapsuleRecord,
        writeRecord: writeCapsuleRecord,
      },
    );
    if (
      started.state !== 'running' ||
      started.entrypoint.kind !== 'available' ||
      started.composeProject.kind !== 'available' ||
      started.readiness.kind !== 'available'
    ) {
      return {
        kind: 'capsule-operation-failed',
        operation: 'start',
        sessionId,
        error:
          started.failure.kind === 'recorded'
            ? started.failure.error
            : { name: 'Error', message: `Capsule startup ended in ${started.state}` },
      };
    }
    return {
      kind: 'capsule-started',
      sessionId,
      system: started.system,
      title: started.title,
      composeProject: started.composeProject.value,
      artifactRoot: started.artifactRoot,
      entrypoint: started.entrypoint.value,
      containers: started.containers,
      networks: started.networks,
      volumes: started.volumes,
      readiness: started.readiness.value,
    };
  } catch (error) {
    return capsuleFailure({ operation: 'start', sessionId, error });
  }
}
