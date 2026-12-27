import { requireInventory as check } from './error.js';
import type { InfrastructureInventory } from './model.js';

type Input = InfrastructureInventory['inputs'][string];
type Node = InfrastructureInventory['nodes'][string];

function checkEvidence({ evidence, repositories, unresolvedEvidenceIds }: InfrastructureInventory) {
  const unresolved = new Set(unresolvedEvidenceIds);
  const depths = new Map<string, number>();
  const visiting = new Set<string>();
  function visit(id: string): number {
    check(Object.hasOwn(evidence, id), 'Missing evidence reference.');
    check(!visiting.has(id), 'Circular evidence inference.');
    check(visiting.size < 64, 'Evidence chain exceeds 64 levels.');
    const cached = depths.get(id);
    if (cached !== undefined) {
      return cached;
    }
    let depth = 1;
    visiting.add(id);
    const proof = evidence[id];
    if (proof.kind === 'source') {
      check(Object.hasOwn(repositories, proof.repositoryId), 'Unknown source repository.');
    } else if (proof.kind === 'inference') {
      for (const ref of proof.basedOn) {
        depth = Math.max(depth, visit(ref) + 1);
      }
    } else {
      check(unresolved.delete(id), 'Unlisted unresolved evidence.');
    }
    visiting.delete(id);
    check(depth <= 64, 'Evidence chain exceeds 64 levels.');
    depths.set(id, depth);
    return depth;
  }
  for (const id of Object.keys(evidence)) {
    visit(id);
  }
  check(unresolved.size === 0, 'Invalid unresolved evidence reference.');
}

function knownNode(node: Node): boolean {
  return (
    node.ownership !== 'unknown' &&
    node.lifecycle !== 'unknown' &&
    node.management !== 'unknown' &&
    (node.kind !== 'participant' ||
      (node.service !== null && node.bootstrap !== 'unknown' && node.readiness.kind !== 'unknown'))
  );
}

function checkNodes({ nodes, repositories, coverage }: InfrastructureInventory) {
  const services = new Set<string>();
  let participants = 0;
  for (const node of Object.values(nodes)) {
    check(
      node.repositoryId === null || Object.hasOwn(repositories, node.repositoryId),
      'Unknown node repository.',
    );
    check(
      coverage === 'partial' || knownNode(node),
      'Reviewed inventory has unresolved node metadata.',
    );
    if (node.kind === 'participant') {
      participants++;
    }
    check(
      node.kind !== 'external-service' || node.service === null,
      'External service cannot claim a Compose binding.',
    );
    if (node.service !== null) {
      check(!services.has(node.service), 'Duplicate service binding.');
      services.add(node.service);
    }
  }
  check(participants > 0, 'Inventory requires a participant.');
}

type Edge = InfrastructureInventory['edges'][string];

function disabledBehavior(input: Input, uses: readonly Edge[]): boolean {
  return (
    input.necessity === 'optional' &&
    input.availability === 'missing' &&
    input.phase === 'execution' &&
    input.consumers.every((consumer) => uses.some((edge) => edge.from === consumer)) &&
    uses.every(
      (edge) =>
        edge.necessity === 'optional' && edge.phase === 'execution' && edge.purpose === 'behavior',
    )
  );
}

function knownInput(input: Input, uses: readonly Edge[]): boolean {
  return (
    input.sensitivity !== 'unknown' &&
    input.necessity !== 'unknown' &&
    input.valueType !== 'unknown' &&
    !input.roles.includes('unknown') &&
    (input.resolution.kind !== 'unknown' || disabledBehavior(input, uses)) &&
    input.availability !== 'unknown' &&
    (input.necessity !== 'mandatory' || input.availability === 'present')
  );
}

function indexUses(edges: InfrastructureInventory['edges']) {
  const uses = new Map<string, Edge[]>();
  for (const edge of Object.values(edges)) {
    if (edge.bindingId !== null) {
      const list = uses.get(edge.bindingId) ?? [];
      list.push(edge);
      uses.set(edge.bindingId, list);
    }
  }
  return uses;
}

function checkInputs({ nodes, inputs, coverage, evidence, edges }: InfrastructureInventory) {
  const byBinding = indexUses(edges);
  const bindings = new Set<string>();
  for (const [id, input] of Object.entries(inputs)) {
    const uses = byBinding.get(id) ?? [];
    check(
      coverage === 'partial' || knownInput(input, uses),
      'Reviewed inventory has unresolved configuration.',
    );
    check(
      !input.roles.includes('authentication') || input.sensitivity !== 'public',
      'Authentication inputs require protected handling.',
    );
    if (input.resolution.kind === 'endpoint') {
      check(Object.hasOwn(nodes, input.resolution.ref), 'Unknown endpoint dependency.');
      check(
        input.consumers.every((consumer) => uses.some((edge) => edge.from === consumer)),
        'Endpoint reference requires a dependency edge for every consumer.',
      );
    }
    if (input.resolution.kind === 'project-reference') {
      check(
        Object.hasOwn(evidence, input.resolution.ref) &&
          evidence[input.resolution.ref].kind === 'source',
        'Project reference requires source evidence.',
      );
    }
    for (const consumer of input.consumers) {
      check(Object.hasOwn(nodes, consumer), 'Unknown configuration consumer.');
      const key = consumer + ':' + input.name;
      check(!bindings.has(key), 'Duplicate consumer configuration.');
      bindings.add(key);
    }
  }
}

function checkFixedBindings({ nodes, edges, evidence }: InfrastructureInventory) {
  for (const edge of Object.values(edges)) {
    if ('fixedBindingEvidenceId' in edge) {
      const proof = evidence[edge.fixedBindingEvidenceId];
      check(
        edge.evidenceIds.includes(edge.fixedBindingEvidenceId) &&
          proof.kind === 'source' &&
          proof.repositoryId === nodes[edge.from].repositoryId,
        'A fixed binding needs direct source evidence from its consumer.',
      );
    }
  }
}

function checkEdges({ nodes, edges, inputs, coverage }: InfrastructureInventory) {
  for (const edge of Object.values(edges)) {
    check(
      Object.hasOwn(nodes, edge.from) && Object.hasOwn(nodes, edge.to),
      'Unknown dependency endpoint.',
    );
    check(
      coverage === 'partial' ||
        (edge.purpose !== 'unknown' && edge.necessity !== 'unknown' && edge.protocol !== 'unknown'),
      'Reviewed inventory has unresolved dependency metadata.',
    );
    if (edge.bindingId !== null) {
      check(Object.hasOwn(inputs, edge.bindingId), 'Unknown dependency binding.');
      const input = inputs[edge.bindingId];
      check(
        input.consumers.includes(edge.from),
        'Dependency binding belongs to a different consumer.',
      );
      check(
        input.resolution.kind !== 'endpoint' || input.resolution.ref === edge.to,
        'Dependency binding points to a different endpoint.',
      );
    }
  }
}

export function checkRelations(inventory: InfrastructureInventory) {
  checkEvidence(inventory);
  check(
    inventory.coverage === 'partial' || inventory.unresolvedEvidenceIds.length === 0,
    'Reviewed inventory has unresolved evidence.',
  );
  for (const item of [
    ...Object.values(inventory.nodes),
    ...Object.values(inventory.edges),
    ...Object.values(inventory.inputs),
  ]) {
    for (const ref of item.evidenceIds) {
      check(Object.hasOwn(inventory.evidence, ref), 'Unknown observation evidence.');
    }
  }
  checkNodes(inventory);
  checkInputs(inventory);
  checkEdges(inventory);
  checkFixedBindings(inventory);
}
