import type { SandboxProgressMode } from '../acquisition/progress.js';
import type { SandboxTelemetryInput } from './telemetry.js';

export interface SandboxEndpointRequest {
  readonly name: string;
  readonly service: string;
  readonly containerPort: number;
}

export interface SandboxInput {
  readonly sandboxId: string;
  readonly projectDirectory: string;
  readonly composeFiles: readonly string[];
  readonly recordDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly serviceSelection: SandboxServiceSelection;
  readonly endpoints: readonly SandboxEndpointRequest[];
  readonly startupTimeoutMs: number;
  readonly stopTimeoutMs: number;
  readonly telemetry: SandboxTelemetryInput;
}

export interface SandboxStartInput {
  readonly sandbox: SandboxInput;
  readonly progress: SandboxProgressMode;
}

// The Compose create preflight builds only explicitly named targets. A dependent
// service may need a build but must never be inspected as an instrumented application.
export type SandboxServiceSelection =
 | SandboxSelection
 | (SandboxSelection & { readonly preparationServices: readonly string[] });

type SandboxSelection =
  | { readonly kind: 'selected'; readonly services: readonly string[] }
  | { readonly kind: 'all'; readonly declaredServices: readonly string[] };
