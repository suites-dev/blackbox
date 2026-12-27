import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { validateSandboxInput, type SandboxInput } from '@suites/blackbox-sandbox';

import { dependencyName, record } from './definition.js';

export interface MockBinding {
  readonly participant: string;
  readonly service: string;
  readonly environment: string;
}
interface Peer {
  readonly name: string;
  readonly binding: MockBinding;
  readonly service: string;
  readonly token: string;
}

const run = promisify(execFile);

async function composeServices(input: SandboxInput) {
  await validateSandboxInput(input);
  try {
    const { stdout } = await run(
      'docker',
      [
        'compose',
        ...input.composeFiles.flatMap((file) => ['--file', file]),
        'config',
        '--format',
        'json',
      ],
      {
        cwd: input.projectDirectory,
        env: { ...process.env, ...input.environment },
        timeout: 15000,
        maxBuffer: 8_388_608,
      },
    );
    const config: unknown = JSON.parse(stdout);
    record(config);
    record(config.services);
    return config.services;
  } catch {
    // The original Compose document and CLI stderr may contain credentials.
    throw new Error(
      'BLOCKED: cannot resolve mock endpoint bindings. Check docker compose config and supply required environment values.',
    );
  }
}

function requireOverride(peer: Peer, services: Record<string, unknown>) {
  const { environment, service, participant } = peer.binding;
  const application: unknown = services[service];
  record(application);
  const env = application.environment;
  if (
    Object.hasOwn(services, peer.service) ||
    !/^[A-Z_][A-Z0-9_]*$/u.test(environment) ||
    typeof env !== 'object' ||
    env === null ||
    !Object.hasOwn(env, environment)
  ) {
    throw new Error(
      `BLOCKED: mock ${peer.name}, participant ${participant}, missing or conflicting endpoint binding ${environment}. Declare the URL in the service's Compose environment and reserve ${peer.service} for the mock.`,
    );
  }
}

export async function mockOverride(input: SandboxInput, peers: readonly Peer[]) {
  const original = await composeServices(input);
  const context = join(await realpath(input.projectDirectory), '.blackbox', 'mocks', 'runtime');
  if ((await realpath(context).catch(() => null)) !== context) {
    throw new Error(
      'BLOCKED: run blackbox mocks install --runtime node in this project before using HTTP mocks.',
    );
  }
  const services: Record<string, object> = {};
  const applications = new Map<
    string,
    { environment: Record<string, string>; depends_on: Record<string, object> }
  >();
  for (const peer of peers) {
    dependencyName(peer.name);
    requireOverride(peer, original);
    const { service, environment } = peer.binding;
    const app = applications.get(service) ?? { environment: {}, depends_on: {} };
    app.environment[environment] = 'http://' + peer.service + ':8080';
    app.depends_on[peer.service] = { condition: 'service_healthy' };
    applications.set(service, app);
    services[peer.service] = {
      build: { context },
      environment: { BLACKBOX_MOCK_NAME: peer.name, BLACKBOX_MOCK_TOKEN: peer.token },
      ports: ['127.0.0.1::9090'],
      cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'],
      restart: 'no',
    };
  }
  return { services: { ...services, ...Object.fromEntries(applications) } };
}
