import { parseCatalogYaml, selectCatalogEntry, type CatalogEntry } from '@suites/blackbox-catalog';
import {
  InfrastructureInventoryError,
  parseInfrastructureInventory,
  type InfrastructureInventory,
} from '@suites/blackbox-discovery';
import { projectFile, readDocument } from './project-file.js';

interface Diagnostic {
  readonly code: string;
  readonly message: string;
}
type Catalog =
  | { readonly status: 'not-requested' | 'not-compared' }
  | { readonly status: 'compared'; readonly digest: string; readonly participantCount: number };

export interface Report {
  readonly kind: 'infrastructure-discovery-validation';
  readonly runtimeVerified: false;
  readonly status: 'valid' | 'invalid' | 'blocked';
  readonly inventory: null | {
    readonly digest: string;
    readonly coverage: string;
    readonly nodeCount: number;
    readonly edgeCount: number;
    readonly inputCount: number;
  };
  readonly catalog: Catalog;
  readonly diagnostics: readonly Diagnostic[];
}

export function invalid(code: string, message: string): Report {
  return {
    kind: 'infrastructure-discovery-validation',
    runtimeVerified: false,
    status: 'invalid',
    inventory: null,
    catalog: { status: 'not-compared' },
    diagnostics: [{ code, message }],
  };
}

// Use positions in sorted maps so a malicious key cannot enter logs or terminal output.
function ordered<T>(values: Readonly<Record<string, T>>): T[] {
  return Object.keys(values)
    .sort()
    .map((id) => values[id]);
}

function prerequisites(inventory: InfrastructureInventory): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  if (inventory.coverage === 'partial') {
    diagnostics.push({
      code: 'partial-coverage',
      message: 'Inventory coverage is partial. Review the selected scope.',
    });
  }
  if (inventory.unresolvedEvidenceIds.length > 0) {
    diagnostics.push({
      code: 'unresolved-evidence',
      message: `Resolve ${inventory.unresolvedEvidenceIds.length} open evidence reference(s).`,
    });
  }
  ordered(inventory.inputs).forEach((input, index) => {
    if (input.necessity === 'mandatory' && input.availability !== 'present') {
      diagnostics.push({
        code: 'required-input',
        message: `Mandatory input #${index + 1} is ${input.availability} during ${input.phase}. Check its resolution reference.`,
      });
    }
  });
  ordered(inventory.edges).forEach((edge, index) => {
    if (
      edge.phase !== 'startup' ||
      edge.purpose !== 'operation' ||
      edge.necessity !== 'mandatory'
    ) {
      return;
    }
    const target = inventory.nodes[edge.to];
    const local =
      target.lifecycle === 'capsule-owned' &&
      target.management === 'managed' &&
      target.service !== null;
    const bound =
      edge.bindingId === null
        ? 'fixedBindingEvidenceId' in edge && local
        : inventory.inputs[edge.bindingId].availability === 'present' &&
          inventory.inputs[edge.bindingId].phase === 'startup';
    if (!bound) {
      diagnostics.push({
        code: 'startup-binding',
        message: `Mandatory startup edge #${index + 1} needs an available input or source evidence of a fixed local binding.`,
      });
    }
  });
  ordered(inventory.nodes).forEach((node, index) => {
    if (
      node.kind === 'participant' &&
      (node.bootstrap === 'unknown' || node.readiness.kind === 'unknown')
    ) {
      diagnostics.push({
        code: 'participant-prerequisites',
        message: `Review bootstrap and readiness for node #${index + 1}.`,
      });
    }
  });
  return diagnostics;
}

function compareServices(
  inventory: InfrastructureInventory,
  entry: CatalogEntry,
  diagnostics: Diagnostic[],
): void {
  const services = new Set<string>();
  const participants = ordered(entry.participants);
  const selected = new Set(participants.map(({ service }) => service));
  ordered(inventory.nodes).forEach((node, index) => {
    if (node.kind === 'external-service') {
      return;
    }
    if (node.service === null) {
      if (node.kind === 'participant') {
        diagnostics.push({
          code: 'missing-service',
          message: `Inventory participant at node #${index + 1} needs a service mapping.`,
        });
      }
      return;
    }
    services.add(node.service);
    if (!selected.has(node.service)) {
      diagnostics.push({
        code: 'missing-in-catalog',
        message: `The selected catalog entry omits the service of node #${index + 1}.`,
      });
    }
  });
  participants.forEach(({ service }, index) => {
    if (!services.has(service)) {
      diagnostics.push({
        code: 'missing-in-inventory',
        message: `Inventory omits the service of catalog participant #${index + 1}.`,
      });
    }
  });
}

async function compareCatalog(
  inventory: InfrastructureInventory,
  entryId: string,
  diagnostics: Diagnostic[],
): Promise<Catalog> {
  const document = await readDocument('blackbox.config.yaml').catch(() => null);
  if (document === null) {
    diagnostics.push({
      code: 'catalog-unavailable',
      message: 'Provide a readable project-root blackbox.config.yaml.',
    });
    return { status: 'not-compared' };
  }
  let entry: CatalogEntry;
  try {
    const config = parseCatalogYaml({
      sourceText: document.text,
      sourceName: 'blackbox.config.yaml',
    });
    if (!Object.hasOwn(config.catalog.entries, entryId)) {
      diagnostics.push({
        code: 'entry-missing',
        message: 'The requested entry is absent. Check blackbox catalog ls.',
      });
      return { status: 'not-compared' };
    }
    entry = selectCatalogEntry({ config, selection: { kind: 'explicit-entry', entryId } }).entry;
  } catch {
    diagnostics.push({
      code: 'catalog-invalid',
      message: 'Correct the root catalog using blackbox catalog validate.',
    });
    return { status: 'not-compared' };
  }
  compareServices(inventory, entry, diagnostics);
  for (const [index, file] of entry.acquisition.files.entries()) {
    if ((await projectFile(file).catch(() => null)) === null) {
      diagnostics.push({
        code: 'compose-unavailable',
        message: `Compose file #${index + 1} must be a regular file within this project.`,
      });
    }
  }
  return {
    status: 'compared',
    digest: document.digest,
    participantCount: Object.keys(entry.participants).length,
  };
}

export async function inspectInventory(file: string, entry: string | undefined): Promise<Report> {
  if (!file.endsWith('.json')) {
    return invalid('inventory-path', 'Use a project-relative .json file.');
  }
  const document = await readDocument(file).catch(() => null);
  if (document === null) {
    return invalid(
      'inventory-unreadable',
      'Provide a regular project-relative UTF-8 JSON file up to 1 MiB without symlinks.',
    );
  }
  let inventory: InfrastructureInventory;
  try {
    inventory = parseInfrastructureInventory(document.text);
  } catch (error) {
    return invalid(
      'inventory-invalid',
      error instanceof InfrastructureInventoryError ? error.message : 'Invalid inventory.',
    );
  }
  const diagnostics = prerequisites(inventory);
  const catalog: Catalog =
    entry === undefined
      ? { status: 'not-requested' }
      : await compareCatalog(inventory, entry, diagnostics);
  return {
    kind: 'infrastructure-discovery-validation',
    runtimeVerified: false,
    status: diagnostics.length === 0 ? 'valid' : 'blocked',
    inventory: {
      digest: document.digest,
      coverage: inventory.coverage,
      nodeCount: Object.keys(inventory.nodes).length,
      edgeCount: Object.keys(inventory.edges).length,
      inputCount: Object.keys(inventory.inputs).length,
    },
    catalog,
    diagnostics,
  };
}
