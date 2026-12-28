import { randomBytes } from 'node:crypto';
import type { InfrastructureInventory } from '@suites/blackbox-discovery';
import { parse } from 'yaml';
import type { VerificationRequirements } from '../plan.js';
import { requireScope } from './conditions.js';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// This is a narrow supported shape for an already trusted project. It does not sandbox builds.
function serviceEnvironment(text: string, service: string, port: number) {
  const doc: unknown = parse(text, { maxAliasCount: 0, uniqueKeys: true });
  requireScope(
    record(doc) &&
      Object.keys(doc).length === 1 &&
      record(doc.services) &&
      Object.keys(doc.services).length === 1 &&
      Object.hasOwn(doc.services, service),
    'single-compose-service-required',
  );
  const spec = doc.services[service];
  const allowed = [
    'image',
    'build',
    'command',
    'working_dir',
    'init',
    'restart',
    'environment',
    'ports',
    'healthcheck',
  ];
  requireScope(
    record(spec) &&
      Object.keys(spec).every((key) => allowed.includes(key)) &&
      (spec.restart === undefined || spec.restart === 'no'),
    'unsupported-compose-service',
  );
  requireScope(
    Array.isArray(spec.ports) &&
      spec.ports.length === 1 &&
      spec.ports[0] === '127.0.0.1::' + String(port),
    'loopback-port-required',
  );
  const environment: unknown = spec.environment === undefined ? {} : spec.environment;
  requireScope(record(environment), 'unsupported-environment');
  return environment;
}

type Input = InfrastructureInventory['inputs'][string];

function generated(input: Input, value: unknown) {
  const key = input.name;
  return (
    input.resolution.kind === 'generated' &&
    input.roles[0] === 'authentication' &&
    input.sensitivity === 'secret' &&
    input.valueType === 'opaque' &&
    /^[A-Z][A-Z0-9_]*_(?:TOKEN|SECRET)$/u.test(key) &&
    !/^(?:DOCKER|COMPOSE|NODE|BLACKBOX)_/u.test(key) &&
    typeof value === 'string' &&
    (value === '$' + key ||
      value === '${' + key + '}' ||
      (value.startsWith('${' + key + ':-') &&
        /^[A-Za-z0-9_-]+\}$/u.test(value.slice(key.length + 4))))
  );
}

export function verifyCompose(
  text: string,
  service: string,
  requirements: VerificationRequirements,
  inventory: InfrastructureInventory,
) {
  const { health, participantId } = requirements;
  const environment = serviceEnvironment(text, service, health.port);
  const remaining = new Set(Object.keys(environment));
  const overrides: Record<string, string> = {};
  for (const input of Object.values(inventory.inputs)) {
    const key = input.name;
    requireScope(
      input.consumers.length === 1 &&
        input.consumers[0] === participantId &&
        input.phase === 'startup' &&
        input.availability === 'present' &&
        input.roles.length === 1 &&
        remaining.delete(key),
      'unresolved-input',
    );
    const value = environment[key];
    if (generated(input, value)) {
      overrides[key] = randomBytes(32).toString('hex');
    } else {
      requireScope(
        key === 'PORT' &&
          input.roles[0] === 'network' &&
          input.sensitivity === 'public' &&
          input.valueType === 'integer' &&
          input.resolution.kind === 'project-reference' &&
          (value === health.port || value === String(health.port)),
        'unsupported-input',
      );
    }
  }
  requireScope(remaining.size === 0, 'undeclared-environment');
  return overrides;
}
