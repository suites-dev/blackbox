export interface VerificationRequirements {
  readonly schemaVersion: 1;
  readonly kind: 'operational-requirements';
  readonly entryId: string;
  readonly participantId: string;
  readonly inventoryDigest: string;
  readonly catalogDigest: string;
  readonly composeDigest: string;
  readonly health: {
    readonly path: string;
    readonly port: number;
    readonly timeoutMs: number;
    readonly expect: { readonly httpStatus: 200; readonly json: { readonly status: string } };
  };
  readonly livenessMs: number;
}

export interface VerificationInput {
  readonly projectDirectory: string;
  readonly requirements: VerificationRequirements;
  readonly requirementsDigest: string;
  readonly service: string;
  readonly catalogParticipant: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly isCurrent: () => Promise<boolean>;
}
