import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { promisify } from 'node:util';

import type { SandboxHandle, SandboxStartInput, startSandbox } from '@suites/blackbox-sandbox';

import { connectMocks, httpControl, type Mocks } from './client.js';
import { mockOverride, type MockBinding } from './sandbox/compose.js';
import { privateControl } from './sandbox/private-control.js';
import { writeOverlay } from './sandbox/overlay.js';

const run = promisify(execFile);
export type MockSandboxHandle =
  | SandboxHandle
  | (SandboxHandle & {
      readonly mockNames: readonly string[];
      readonly mocks: Mocks;
    });
export function hasMocks(
  handle: SandboxHandle,
): handle is Extract<MockSandboxHandle, { readonly mocks: Mocks }> {
  return 'mocks' in handle && 'mockNames' in handle;
}

async function ownedPeer(project: string, service: string) {
  const { stdout } = await run(
    'docker',
    [
      'ps',
      '--quiet',
      '--no-trunc',
      '--filter',
      'label=com.docker.compose.project=' + project,
      '--filter',
      'label=com.docker.compose.service=' + service,
    ],
    { timeout: 5000 },
  );
  const id = stdout.trim();
  if (!/^[a-f0-9]{64}$/u.test(id)) {
    throw new Error('Expected exactly one owned mock container');
  }
  return id;
}

async function controlOrigin(id: string) {
  const port = await run('docker', ['port', id, '9090/tcp'], { timeout: 5000 });
  if (!/^127\.0\.0\.1:\d+$/u.test(port.stdout.trim())) {
    throw new Error('Mock control must be loopback-only');
  }
  return 'http://' + port.stdout.trim();
}

export async function startMockSandbox(
  request: SandboxStartInput,
  bindings: Readonly<Record<string, MockBinding>> | undefined,
  start: typeof startSandbox,
): Promise<MockSandboxHandle> {
  if (bindings === undefined) {
    return start(request);
  }
  const input = request.sandbox;
  const peers = Object.entries(bindings).map(([name, binding]) => ({
    name,
    binding,
    service: 'bb-mock-' + name,
    token: randomBytes(32).toString('hex'),
  }));
  const { services, privatePeers } = await mockOverride(input, peers);
  const { file, path } = await writeOverlay(input.projectDirectory, { services });
  let sandbox: SandboxHandle;
  try {
    sandbox = await start({
      ...request,
      sandbox: {
        ...input,
        composeFiles: [...input.composeFiles, file],
        serviceSelection: {
          ...input.serviceSelection,
          preparationServices: peers.map(({ service }) => service),
        },
      },
    });
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
  const stop = sandbox.stop.bind(sandbox);
  try {
    const endpoints = await Promise.all(
      peers.map(async ({ name, token, service }) => {
        const id = await ownedPeer(sandbox.projectName, service);
        const control = privatePeers.has(service)
          ? privateControl({ id, name, token })
          : httpControl({ origin: await controlOrigin(id), token });
        return [name, control] as const;
      }),
    );
    const mocks = connectMocks(Object.fromEntries(endpoints));
    const mockNames = Object.freeze(Object.keys(bindings));
    const handle = Object.assign(sandbox, {
      mocks,
      mockNames,
      stop: async (options: Parameters<SandboxHandle['stop']>[0]) => {
        mocks.dispose();
        try {
          return await stop(options);
        } finally {
          await rm(path, { force: true });
        }
      },
    });
    await Promise.all(mockNames.map((name) => mocks[name].calls()));
    return handle;
  } catch (error) {
    try {
      await sandbox.stop({ reason: 'failed' });
    } finally {
      await rm(path, { force: true });
    }
    throw error;
  }
}
