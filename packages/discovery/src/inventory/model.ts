import type { Lifecycle, Ownership } from '../model/graph.js';

type Dictionary<T> = Readonly<Record<string, T>>;
type Phase = 'build' | 'startup' | 'execution' | 'observation' | 'cleanup';
type Necessity = 'mandatory' | 'conditional' | 'optional' | 'unknown';
type Evidence = Readonly<
  | { kind: 'source'; repositoryId: string; path: string; locator: string }
  | { kind: 'inference'; basedOn: readonly string[]; reasonCode: string }
  | { kind: 'unresolved'; reasonCode: string }
>;

type Node = Readonly<{
  ownership: Ownership;
  lifecycle: Lifecycle;
  management: 'managed' | 'unmanaged' | 'unknown';
  service: string | null;
  evidenceIds: readonly string[];
}> &
  Readonly<
    | {
        kind: 'participant';
        repositoryId: string;
        bootstrap: 'none' | 'migrations' | 'initialization' | 'unknown';
        readiness: Readonly<
          { kind: 'http'; port: number; path: string } | { kind: 'process' | 'unknown' }
        >;
      }
    | { kind: 'resource' | 'external-service'; repositoryId: string | null }
  >;

type Edge = Readonly<{
  kind: 'requires';
  from: string;
  to: string;
  phase: Phase;
  purpose: 'operation' | 'behavior' | 'unknown';
  necessity: Necessity;
  condition: string | null;
  protocol: string;
  evidenceIds: readonly string[];
}> &
  Readonly<{ bindingId: string | null } | { bindingId: null; fixedBindingEvidenceId: string }>;

type Role =
  | 'connectivity'
  | 'authentication'
  | 'network'
  | 'resource-id'
  | 'feature-flag'
  | 'runtime'
  | 'bootstrap'
  | 'limit'
  | 'observability'
  | 'business'
  | 'unknown';

type Input = Readonly<{
  name: string;
  consumers: readonly string[];
  roles: readonly Role[];
  valueType:
    | 'url'
    | 'connection-string'
    | 'integer'
    | 'boolean'
    | 'duration'
    | 'identifier'
    | 'opaque'
    | 'unknown';
  sensitivity: 'public' | 'sensitive' | 'secret' | 'unknown';
  necessity: Necessity;
  phase: Phase;
  availability: 'present' | 'missing' | 'unknown';
  resolution: Readonly<
    | { kind: 'secret-reference' | 'endpoint' | 'generated' | 'project-reference'; ref: string }
    | { kind: 'default' | 'unknown' }
  >;
  evidenceIds: readonly string[];
}>;

/** Static observations only. The catalog owns execution details and no values belong here. */
export type InfrastructureInventory = Readonly<{
  schemaVersion: 1;
  kind: 'infrastructure-discovery';
  id: string;
  coverage: 'partial' | 'reviewed';
  repositories: Dictionary<Readonly<{ repository: string; revision: string }>>;
  evidence: Dictionary<Evidence>;
  nodes: Dictionary<Node>;
  edges: Dictionary<Edge>;
  inputs: Dictionary<Input>;
  unresolvedEvidenceIds: readonly string[];
}>;
