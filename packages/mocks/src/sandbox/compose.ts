import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { validateSandboxInput, type SandboxInput } from '@suites/blackbox-sandbox';

import { dependencyName, record } from '../definition.js';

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
    record(config.networks);
    if (typeof config.name !== 'string') {
      throw new Error('Missing Compose project name');
    }
    return { services: config.services, networks: config.networks, name: config.name };
  } catch {
    // The original Compose document and CLI stderr may contain credentials.
    throw new Error(
      'BLOCKED: mock cannot resolve endpoint bindings. Check docker compose config and supply required environment values.',
    );
  }
}

export function requireOverride(peer: Peer, services: Record<string, unknown>) {
  const { environment, service, participant } = peer.binding;
  const application: unknown = services[service];
  const env =
    typeof application === 'object' && application !== null && 'environment' in application
      ? application.environment
      : undefined;
  if (
    Object.hasOwn(services, peer.service) ||
    !/^[A-Z_][A-Z0-9_]*$/u.test(environment) ||
    typeof env !== 'object' ||
    env === null ||
    typeof Reflect.get(env, environment) !== 'string' ||
    !Object.hasOwn(env, environment) ||
    !/_(?:URL|ENDPOINT)$/u.test(environment)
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
    throw new Error('BLOCKED: run blackbox mocks install in this project before using HTTP mocks.');
  }
  return composePatch(original.services, peers, context, original);
}

interface Topology {
  readonly name: string;
  readonly networks: Record<string, unknown>;
}

// Use the normalized Compose model. Joining just one project-scoped network
// avoids copying application aliases, static addresses or external membership.
function peerNetwork(application: unknown, topology: Topology) {
  record(application);
  const networks = application.networks;
  if (!('network_mode' in application) && typeof networks === 'object' && networks !== null) {
    for (const key of Object.keys(networks)) {
      const network = topology.networks[key];
      if (
        typeof network === 'object' &&
        network !== null &&
        'name' in network &&
        network.name === topology.name + '_' + key &&
        !('external' in network && network.external)
      ) {
        if ('internal' in network && typeof network.internal !== 'boolean') {
          throw new Error('BLOCKED: invalid Compose network isolation setting.');
        }
        return { key, internal: 'internal' in network && network.internal === true };
      }
    }
  }
  throw new Error(
    'BLOCKED: the mock needs a project-scoped Compose network shared with its application.',
  );
}

export function composePatch(
  original: Record<string, unknown>,
  peers: readonly Peer[],
  context: string,
  topology: Topology,
) {
  const privatePeers = new Set<string>();
  const services: Record<string, object> = {};
  const applications = new Map<
    string,
    { environment: Record<string, string>; depends_on: Record<string, object> }
  >();
  for (const peer of peers) {
    dependencyName(peer.name);
    requireOverride(peer, original);
    const { service, environment } = peer.binding;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(service) || peer.service !== 'bb-mock-' + peer.name) {
      throw new Error('Invalid Compose mock identity');
    }
    const app = applications.get(service) ?? { environment: {}, depends_on: {} };
    if (Object.hasOwn(app.environment, environment)) {
      throw new Error(
        'BLOCKED: mock ' +
          peer.name +
          ' conflicts with another endpoint override on ' +
          peer.binding.participant +
          ' ' +
          environment,
      );
    }
    app.environment[environment] = 'http://' + peer.service + ':8080';
    app.depends_on[peer.service] = { condition: 'service_healthy' };
    applications.set(service, app);
    const network = peerNetwork(original[service], topology);
    if (network.internal) {
      privatePeers.add(peer.service);
    }
    services[peer.service] = {
      build: { context },
      networks: [network.key],
      restart: 'no',
      environment: { BLACKBOX_MOCK_NAME: peer.name, BLACKBOX_MOCK_TOKEN: peer.token },
      ...(network.internal ? {} : { ports: ['127.0.0.1::9090'] }),
      cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'],
    };
  }
  return { privatePeers, services: { ...services, ...Object.fromEntries(applications) } };
}
