/** Operational observations only. A match says which rule answered, not whether a test passed. */
export type CapsuleMockEvent =
  | { readonly kind: 'configured'; readonly definition: string }
  | { readonly kind: 'reset' }
  | { readonly kind: 'unavailable' }
  | {
      readonly kind: 'interaction';
      readonly sequence: number;
      readonly method: string;
      readonly path: string;
      readonly status: number;
      readonly matched: boolean;
    };

export interface CapsuleMockHistory {
  readonly dependency: string;
  /** Includes calls omitted by either the provider or Capsule. */
  readonly total: number;
  /** Last observed provider counter since the most recent reset. */
  readonly sinceReset: number;
  readonly omittedCalls: number;
  readonly omittedEvents: number;
  readonly events: readonly CapsuleMockEvent[];
}

export interface CapsuleMockSnapshot {
  readonly omittedDependencies: number;
  readonly dependencies: readonly CapsuleMockHistory[];
}

/** Older sessions and sessions without mock bindings have no mock section. */
export type CapsuleMockEvidence = Partial<{
  readonly mocks: CapsuleMockSnapshot;
}>;
