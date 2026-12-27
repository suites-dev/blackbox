import type { CatalogSandboxInput } from '@suites/blackbox-catalog';
import { nodeRuntimeActivationAdapters } from '@suites/blackbox-inst-runtime-node';
import { hasMocks, startMockSandbox, type MockSandboxHandle } from '@suites/blackbox-mocks/sandbox';
import type { startSandbox } from '@suites/blackbox-sandbox';

import { attemptMocks } from './mocks/attempt.js';
import type { resolveCollectorRuntime } from './collector-runtime.js';
import type { createSandboxTelemetry, TelemetryAuthorization } from './telemetry.js';
import type { AttemptProgress } from '../reporting/events.js';
import { reportSandboxProgress } from '../reporting/sandbox-progress.js';

interface SandboxStartPorts {
  readonly resolveCollectorRuntime: typeof resolveCollectorRuntime;
  readonly createTelemetry: typeof createSandboxTelemetry;
  readonly startSandbox: typeof startSandbox;
}

export async function startAttemptSandbox(input: {
  readonly plan: CatalogSandboxInput;
  readonly sessionId: string;
  readonly executionId: string;
  readonly authorization: TelemetryAuthorization;
  readonly recordDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly ports: SandboxStartPorts;
  readonly progress: AttemptProgress;
}): Promise<MockSandboxHandle> {
  const collectorRuntime = await input.ports.resolveCollectorRuntime();
  const telemetry = await input.ports.createTelemetry({
    plan: input.plan,
    sessionId: input.sessionId,
    executionId: input.executionId,
    authorization: input.authorization,
    collectorRuntime,
    adapters: nodeRuntimeActivationAdapters,
  });
  const request = {
    sandbox: {
      sandboxId: input.executionId,
      projectDirectory: input.plan.projectDirectory,
      composeFiles: input.plan.composeFiles,
      recordDirectory: input.recordDirectory,
      environment: { ...input.plan.environment, ...input.environment },
      serviceSelection: { kind: 'selected', services: input.plan.services },
      endpoints: input.plan.endpoints.map(({ name, service, containerPort }) => ({
        name,
        service,
        containerPort,
      })),
      startupTimeoutMs: Math.max(
        ...input.plan.readiness.map(({ timeoutMs }) => timeoutMs),
        120_000,
      ),
      stopTimeoutMs: 60_000,
      telemetry,
    },
    progress: {
      kind: 'events',
      sink: {
        emit: (event) => {
          reportSandboxProgress(input.progress, event);
        },
      },
    },
  } satisfies Parameters<typeof startSandbox>[0];
  const bindings = 'mocks' in input.plan ? input.plan.mocks : undefined;
  return startMockSandbox(request, bindings, (options) => input.ports.startSandbox(options));
}

export type AttemptMockFixtures = Partial<Readonly<Record<'mocks', ReturnType<typeof attemptMocks>>>>;

export function mockFixtures(sandbox: MockSandboxHandle): AttemptMockFixtures {
  return hasMocks(sandbox) ? { mocks: attemptMocks(sandbox.mocks) } : {};
}
