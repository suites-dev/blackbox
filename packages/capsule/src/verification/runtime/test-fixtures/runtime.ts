import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';

import { composeProjectName, type ComposeServiceObservation } from '@suites/blackbox-sandbox';
import { vi, type TestContext } from 'vitest';

import type { VerificationInput } from '../../plan.js';
import type { Started } from '../participants.js';
import type { verifyCapsuleEnvironment } from '../index.js';

export const secret = 'sensitive-canary';
export const ready = '{"status":"ready"}';
export const contract = {
  path: '/health',
  port: 8080,
  timeoutMs: 1500,
  expect: { httpStatus: 200, json: { status: 'ready' } },
} as const;

export async function listener(context: TestContext, respond: RequestListener) {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    res.setHeader('content-type', 'application/json; charset=utf-8');
    respond(req, res);
  });
  context.onTestFinished(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected ephemeral port');
  }
  const { port } = address;
  return {
    entrypoint: { host: '127.0.0.1', port, url: `http://127.0.0.1:${port}`, protocol: 'http' },
    requests,
  };
}

export const worker = {
  containerId: 'worker-id',
  containerName: 'worker-1',
  service: 'worker',
  state: 'running',
  health: 'healthy',
  termination: { kind: 'none' },
} satisfies ComposeServiceObservation;

export async function fixture(context: TestContext) {
  const { entrypoint, requests } = await listener(context, (_req, res) => {
    res.end(ready);
  });
  const sessionId = 'quiet-sky-ada-100001';
  const executionId = '00000000-0000-4000-8000-000000000001';
  const projectName = composeProjectName({ sandboxId: executionId });
  const controller = new AbortController();
  const input = {
    projectDirectory: '/virtual',
    isCurrent: () => Promise.resolve(true),
    requirements: {
      schemaVersion: 1,
      kind: 'operational-requirements',
      entryId: 'check',
      participantId: 'shop.worker',
      health: contract,
      livenessMs: 15,
      inventoryDigest: 'a'.repeat(64),
      catalogDigest: 'b'.repeat(64),
      composeDigest: 'c'.repeat(64),
    },
    requirementsDigest: 'd'.repeat(64),
    service: 'worker',
    catalogParticipant: 'app',
    environment: { TOKEN: secret },
    signal: controller.signal,
  } satisfies VerificationInput;
  const started = {
    kind: 'capsule-started',
    system: 'check',
    sessionId,
    entrypoint,
    composeProject: projectName,
    title: 'verification',
    artifactRoot: '',
    networks: [],
    volumes: [],
    readiness: { url: entrypoint.url + '/health', status: 'ready', durationMs: 1 },
    containers: [{ ...worker, participant: 'app', host: '127.0.0.1', networkNames: [] }],
  } satisfies Started;
  let stopped = false;
  type Runtime = NonNullable<Parameters<typeof verifyCapsuleEnvironment>[1]>;
  const runtime = {
    start: vi.fn<Runtime['start']>(() => Promise.resolve(started)),
    stop: vi.fn<Runtime['stop']>(() => {
      stopped = true;
      return Promise.resolve({
        kind: 'capsule-stopped',
        sessionId,
        cleanup: 'complete',
        alreadyStopped: false,
      } as const);
    }),
    read: vi.fn<Runtime['read']>(() =>
      Promise.resolve({
        system: 'check',
        sessionId,
        executionId,
        state: 'stopped',
        cleanup: { kind: 'complete' },
      }),
    ),
    inspect: vi.fn<Runtime['inspect']>(() =>
      Promise.resolve({
        containers: stopped ? [] : [worker],
        resources: [],
      }),
    ),
  } satisfies Runtime;
  return { input, runtime, controller, requests, projectName, started };
}
