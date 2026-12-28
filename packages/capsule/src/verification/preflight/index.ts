import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { parseCatalogYaml, selectCatalogEntry, type CatalogEntry } from '@suites/blackbox-catalog';
import {
  parseDiscoveryJson,
  parseInfrastructureInventory,
  readDiscoveryDocument,
  type InfrastructureInventory,
} from '@suites/blackbox-discovery';
import type { VerificationInput, VerificationRequirements } from '../plan.js';
import { requireScope, VerificationPrecondition } from './conditions.js';
import { verifyCompose } from './compose.js';

const schema = JSON.parse(
  readFileSync(
    new URL('../../../schema/operational-requirements-v1.json', import.meta.url),
    'utf8',
  ),
) as object;
const valid = new Ajv2020({ strict: true, ownProperties: true }).compile<VerificationRequirements>(
  schema,
);

export interface VerificationRequest {
  readonly projectDirectory: string;
  readonly entry: string;
  readonly inventory: string;
  readonly requirements: string;
}

function select(text: string, entryId: string) {
  const config = parseCatalogYaml({ sourceText: text, sourceName: 'blackbox.config.yaml' });
  requireScope(Object.hasOwn(config.catalog.entries, entryId), 'missing-catalog-entry');
  return selectCatalogEntry({ config, selection: { kind: 'explicit-entry', entryId } }).entry;
}

function scope(inventory: InfrastructureInventory, entry: CatalogEntry, participantId: string) {
  const { entrypoint } = entry;
  requireScope(
    inventory.coverage === 'reviewed' && inventory.unresolvedEvidenceIds.length === 0,
    'reviewed-inventory-required',
  );
  requireScope(
    entry.kind === 'subsystem' &&
      entry.acquisition.files.length === 1 &&
      Object.keys(entry.participants).length === 1 &&
      Object.hasOwn(entry.participants, entrypoint.participant) &&
      Object.entries(inventory.nodes).every(
        ([id, node]) =>
          id === participantId ||
          (node.kind === 'resource' && node.service === null && node.lifecycle === 'preexisting'),
      ),
    'single-subsystem-service-required',
  );
  requireScope(
    // A catalog binding adds a peer even when Compose declares only one service.
    !('mocks' in entry) &&
      Object.values(inventory.edges).every(
        (edge) =>
          edge.from === participantId &&
          edge.phase === 'build' &&
          inventory.nodes[edge.to].kind === 'resource',
      ),
    'runtime-dependencies-unsupported',
  );
}

function participant(
  inventory: InfrastructureInventory,
  entry: CatalogEntry,
  requirements: VerificationRequirements,
) {
  const { participantId, health } = requirements;
  const { entrypoint } = entry;
  scope(inventory, entry, participantId);
  const node = inventory.nodes[participantId];
  const selected = entry.participants[entrypoint.participant];
  requireScope(
    Object.hasOwn(inventory.nodes, participantId) &&
      node.kind === 'participant' &&
      node.lifecycle === 'capsule-owned' &&
      node.management === 'managed' &&
      node.bootstrap === 'none' &&
      node.service === selected.service &&
      selected.role === 'entrypoint',
    'participant-mismatch',
  );
  requireScope(
    entrypoint.protocol === 'http' &&
      node.readiness.kind === 'http' &&
      node.readiness.port === health.port &&
      entrypoint.containerPort === health.port &&
      node.readiness.path === health.path &&
      entrypoint.readiness.path === health.path,
    'readiness-mismatch',
  );
  return selected.service;
}

async function document(projectDirectory: string, name: string, label: string, expected?: string) {
  const file = await readDiscoveryDocument(name, projectDirectory).catch(() => null);
  requireScope(file !== null, label + '-unavailable');
  const digest = file.digest.slice('sha256:'.length);
  requireScope(expected === undefined || expected === digest, label + '-digest-mismatch');
  return { text: file.text, digest };
}

export async function preflight(
  request: VerificationRequest,
  signal: AbortSignal,
): Promise<VerificationInput> {
  const { projectDirectory } = request;
  const file = await document(projectDirectory, request.requirements, 'requirements');
  const requirements = parseDiscoveryJson(file.text);
  if (!valid(requirements)) {
    throw new VerificationPrecondition('invalid', 'invalid-requirements');
  }
  // Keep the expectation and its digest bound together across asynchronous probes.
  Object.freeze(requirements.health.expect.json);
  Object.freeze(requirements.health.expect);
  Object.freeze(requirements.health);
  Object.freeze(requirements);
  requireScope(requirements.entryId === request.entry, 'entry-mismatch');
  const source = await document(
    projectDirectory,
    request.inventory,
    'inventory',
    requirements.inventoryDigest,
  );
  const inventory = parseInfrastructureInventory(source.text);
  const catalog = await document(
    projectDirectory,
    'blackbox.config.yaml',
    'catalog',
    requirements.catalogDigest,
  );
  const entry = select(catalog.text, request.entry);
  const service = participant(inventory, entry, requirements);
  const compose = await document(
    projectDirectory,
    entry.acquisition.files[0],
    'compose',
    requirements.composeDigest,
  );
  const environment = verifyCompose(compose.text, service, requirements, inventory);
  // Detect edits during the live attempt. Worktrees must remain trusted and stable throughout.
  const isCurrent = async () => {
    const reviewed = [
      [request.requirements, file.digest],
      [request.inventory, source.digest],
      ['blackbox.config.yaml', catalog.digest],
      [entry.acquisition.files[0], compose.digest],
    ];
    for (const [name, digest] of reviewed) {
      const current = await readDiscoveryDocument(name, projectDirectory).catch(() => null);
      if (current === null || current.digest !== 'sha256:' + digest) {
        return false;
      }
    }
    return true;
  };
  return {
    projectDirectory,
    signal,
    isCurrent,
    requirements,
    requirementsDigest: file.digest,
    service,
    catalogParticipant: entry.entrypoint.participant,
    environment,
  };
}
