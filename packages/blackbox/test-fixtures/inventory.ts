export function catalog(service: string, canary: string) {
  const participant = 'web';
  const entry = {
    kind: 'subsystem',
    acquisition: { adapter: 'docker-compose@1', files: ['compose.yml'] },
    entrypoint: {
      participant,
      protocol: 'http',
      containerPort: 8080,
      readiness: { path: '/health', timeoutMs: 1000 },
    },
    participants: { web: { service, role: 'entrypoint', runtime: 'node' } },
    drivers: {},
    observation: {
      policyId: 'none',
      boundaries: [],
      requiredBoundaries: [],
      terminalObservationWindowMs: 0,
      redaction: { requestBodies: 'not-captured', headers: [], dynamicIdentifiers: 'omitted' },
    },
  };
  return JSON.stringify({
    schemaVersion: 1,
    catalog: {
      default: 'other',
      entries: {
        selected: entry,
        other: {
          ...entry,
          participants: { web: { service: canary, role: 'entrypoint', runtime: 'node' } },
        },
      },
    },
  });
}

export function reviewedInventory() {
  return (
    JSON.stringify({
      schemaVersion: 1,
      kind: 'infrastructure-discovery',
      id: 'shop',
      coverage: 'reviewed',
      repositories: { shop: { repository: 'org/shop', revision: 'a'.repeat(40) } },
      evidence: {
        source: { kind: 'source', repositoryId: 'shop', path: 'app.ts', locator: 'main' },
      },
      nodes: {
        web: {
          kind: 'participant',
          repositoryId: 'shop',
          ownership: 'project',
          lifecycle: 'capsule-owned',
          management: 'managed',
          evidenceIds: ['source'],
          service: 'checkout',
          bootstrap: 'none',
          readiness: { kind: 'http', port: 8080, path: '/health' },
        },
      },
      edges: {},
      inputs: {},
      unresolvedEvidenceIds: [],
    }) + '\n'
  );
}
