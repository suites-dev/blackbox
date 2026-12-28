import type { CatalogEntry, CatalogSandboxInput } from '@suites/blackbox-catalog';
import type { SandboxHandle } from '@suites/blackbox-sandbox';

import { awaitReadiness, localReadinessUrl } from '../execution/commands.js';
import type { CapsuleManagerBootstrap } from '../protocol.js';
import { capsuleSandboxRecordDirectory, recordedError } from '../records.js';
import type {
  CapsuleContainerDetails,
  CapsuleEntrypoint,
  CapsuleReadinessDetails,
} from '../model/environment.js';
import { CapsuleStageError, emitProgress, runStartStage } from './progress.js';
import { startMockSandbox, type CapsuleManagerPorts } from './ports.js';
import { sandboxProgressBridge } from './sandbox-progress.js';
import { verifyRequiredInstrumentationActivations } from './activation/verification.js';
import { capsuleSandboxTelemetry, type CapsuleTelemetryAuthorization } from './telemetry.js';
import type { CapsuleCollectorRuntime } from './collector-runtime.js';

export interface AcquiredCapsuleSandbox {
  readonly sandbox: SandboxHandle;
  readonly entrypoint: CapsuleEntrypoint;
  readonly containers: readonly CapsuleContainerDetails[];
  readonly networks: readonly string[];
  readonly volumes: readonly string[];
  readonly readiness: CapsuleReadinessDetails;
}

function entrypoint(sandbox: SandboxHandle, protocol: string): CapsuleEntrypoint {
  const endpoint = sandbox.endpoints.get('entrypoint');
  if (endpoint === undefined) {
    throw new Error('Sandbox did not return the required entrypoint');
  }
  return {
    url: `${protocol}://${endpoint.host}:${endpoint.port}`,
    host: endpoint.host,
    port: endpoint.port,
    protocol,
  };
}

async function publishAcquisition(input: {
  readonly bootstrap: CapsuleManagerBootstrap;
  readonly sandbox: SandboxHandle;
  readonly entry: CatalogEntry;
  readonly capsuleEntrypoint: CapsuleEntrypoint;
}): Promise<readonly CapsuleContainerDetails[]> {
  const containers = Object.entries(input.entry.participants).map(([participant, config]) => {
    const view = input.sandbox.getContainer({ service: config.service });
    return {
      participant,
      service: config.service,
      containerId: view.testcontainer.id,
      containerName: view.testcontainer.name,
      host: view.testcontainer.host,
      networkNames: [...view.testcontainer.networkNames],
    };
  });
  await emitProgress(input.bootstrap, {
    kind: 'endpoint-mapped',
    sessionId: input.bootstrap.sessionId,
    endpoint: input.capsuleEntrypoint,
  });
  return containers;
}

async function verifyReadiness(input: {
  readonly bootstrap: CapsuleManagerBootstrap;
  readonly entry: CatalogEntry;
  readonly entrypoint: CapsuleEntrypoint;
}): Promise<CapsuleReadinessDetails> {
  const started = Date.now();
  const localOnly = 'localOnly' in input.bootstrap && input.bootstrap.localOnly === true;
  const path = input.entry.entrypoint.readiness.path;
  const url = (
    localOnly
      ? localReadinessUrl(input.entrypoint, path)
      : new URL(path, `${input.entrypoint.url}/`)
  ).toString();
  await emitProgress(input.bootstrap, {
    kind: 'readiness-started',
    sessionId: input.bootstrap.sessionId,
    url,
    timeoutMs: input.entry.entrypoint.readiness.timeoutMs,
  });
  await runStartStage('readiness', () =>
    awaitReadiness(
      {
        entrypoint: input.entrypoint,
        path,
        timeoutMs: input.entry.entrypoint.readiness.timeoutMs,
      },
      localOnly,
    ),
  );
  const readiness = {
    url,
    status: 'ready',
    durationMs: Date.now() - started,
  } satisfies CapsuleReadinessDetails;
  await emitProgress(input.bootstrap, {
    kind: 'readiness-succeeded',
    sessionId: input.bootstrap.sessionId,
    url,
    durationMs: readiness.durationMs,
  });
  return readiness;
}

interface PlannedSandboxInput {
  readonly bootstrap: CapsuleManagerBootstrap;
  readonly plan: CatalogSandboxInput;
  readonly entry: CatalogEntry;
  readonly ports: CapsuleManagerPorts;
  readonly authorization: CapsuleTelemetryAuthorization;
  readonly collectorRuntime: CapsuleCollectorRuntime;
}

export async function startPlannedSandbox(input: PlannedSandboxInput): Promise<{
  readonly sandbox: SandboxHandle;
  readonly flushProgress: () => Promise<void>;
}> {
  const projectName = input.ports.sandbox.projectName({ sandboxId: input.bootstrap.executionId });
  await emitProgress(input.bootstrap, {
    kind: 'compose-configured',
    sessionId: input.bootstrap.sessionId,
    projectName,
  });
  await emitProgress(input.bootstrap, {
    kind: 'acquisition-started',
    sessionId: input.bootstrap.sessionId,
    projectName,
  });
  const progress = sandboxProgressBridge({ bootstrap: input.bootstrap, entry: input.entry });
  // The Testcontainers start-up budget: the readiness timeouts, at least two minutes.
  const startupTimeoutMs = Math.max(
    ...input.plan.readiness.map(({ timeoutMs }) => timeoutMs),
    120_000,
  );
  const started = Date.now();
  const operation = runStartStage('acquisition', async () => {
    const telemetry = await capsuleSandboxTelemetry(input);
    return startMockSandbox(
      {
        sandbox: {
          sandboxId: input.bootstrap.executionId,
          projectDirectory: input.plan.projectDirectory,
          composeFiles: input.plan.composeFiles,
          recordDirectory: capsuleSandboxRecordDirectory(input.bootstrap),
          environment: { ...input.plan.environment, ...input.bootstrap.environment },
          serviceSelection: { kind: 'selected', services: input.plan.services },
          endpoints: input.plan.endpoints.map(({ name, service, containerPort }) => ({
            name,
            service,
            containerPort,
          })),
          startupTimeoutMs,
          stopTimeoutMs: 60_000,
          telemetry,
        },
        progress: progress.mode,
      },
      'mocks' in input.plan ? input.plan.mocks : undefined,
      (request) => input.ports.sandbox.start(request),
    );
  });
  let sandbox: SandboxHandle;
  try {
    sandbox = await operation;
  } catch (error) {
    try {
      await progress.flush();
    } catch (persistenceError) {
      throw combinedStartFailure({ error, persistenceError });
    }
    throw error;
  }
  const durationMs = Date.now() - started;
  return {
    sandbox,
    flushProgress: async () => {
      await runStartStage('persistence', progress.flush);
      await emitProgress(input.bootstrap, {
        kind: 'acquisition-completed',
        sessionId: input.bootstrap.sessionId,
        durationMs,
        startupTimeoutMs,
      });
    },
  };
}

export async function completePlannedSandbox(
  input: PlannedSandboxInput & { readonly sandbox: SandboxHandle },
): Promise<AcquiredCapsuleSandbox> {
  const sandbox = input.sandbox;
  const capsuleEntrypoint = entrypoint(sandbox, input.entry.entrypoint.protocol);
  const containers = await publishAcquisition({ ...input, sandbox, capsuleEntrypoint });
  const resources = sandbox.inspectResources({ kind: 'owned-compose-resources' });
  const networks = resources.networks.map(({ name }) => name).sort();
  const volumes = resources.volumes.map(({ name }) => name).sort();
  await runStartStage('acquisition', () =>
    verifyRequiredInstrumentationActivations({
      kind: 'verify-required-instrumentation-activations',
      plan: input.plan,
      sandbox,
      authorizationToken: input.authorization.controlToken,
      sessionId: input.bootstrap.sessionId,
      executionId: input.bootstrap.executionId,
      timeoutMs: input.entry.entrypoint.readiness.timeoutMs,
    }),
  );
  const readiness = await verifyReadiness({
    bootstrap: input.bootstrap,
    entry: input.entry,
    entrypoint: capsuleEntrypoint,
  });
  return { sandbox, entrypoint: capsuleEntrypoint, containers, networks, volumes, readiness };
}

function combinedStartFailure(input: {
  readonly error: unknown;
  readonly persistenceError: unknown;
}): CapsuleStageError {
  const acquisition = recordedError(input.error);
  const persistence = recordedError(input.persistenceError);
  return new CapsuleStageError(
    'persistence',
    new AggregateError(
      [input.error, input.persistenceError],
      `Acquisition failed: ${acquisition.message}; progress persistence failed: ${persistence.message}`,
    ),
  );
}
