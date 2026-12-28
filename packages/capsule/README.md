# Capsule

`@suites/blackbox-capsule` is the public alpha package that provides
the runtime environment for investigations and owns their retained execution records
and report semantics. An experiment is the procedure carried out in a Capsule; it is
not a separate CLI object here. The [CLI](../cli/README.md) is the user-facing
composition layer.

Its API is still evolving during alpha releases.

Capsule is the interactive system-test path. Native Playwright fixtures separately
reuse the Sandbox layer underneath; this package does not provide or wrap their test
API.

## Standalone operational verification

Use [`blackbox capsule verify`](skills/capsule/references/operational-verification.md) to verify
one trusted HTTP subsystem against a reviewed discovery inventory, an explicit catalog entry
and [predeclared requirements](schema/operational-requirements-v1.json). It starts a fresh
Capsule, samples the owned container, probes the exact response, stops it and checks for
remaining owned resources. The [JSON receipt](schema/capsule-verification-v1.json) and HTML
report bind that session to the reviewed inputs. Verification blocks multiple services, catalog
mock bindings and runtime dependencies. A pass covers only the sampled liveness and health contract.

**Startup compatibility.** All Capsule starts now require the readiness path to stay
on the acquired origin and return a direct successful response. Ordinary starts keep their
existing two-second per-probe cap. A catalog relying on a redirect or a different host must point to a direct
readiness endpoint on the acquired service. The stricter startup deadline, loopback and
response body requirements apply only to `capsule verify`.

## Agent skill

Capsule owns the operational agent guidance for lifecycle, execution, observation,
evidence, reports, repair, and cleanup under [`skills/capsule`](skills/capsule).
The public `@suites/blackbox-capsule/skills` ESM entrypoint contributes it to the
Skills registry when this package is a selected CLI plugin. Discovery may route live
work to this skill, but neither Discovery nor the Skills registry imports or installs
Capsule. If Capsule is not selected, its skill is unavailable and Discovery remains
limited to static work.

## How The Pieces Fit

```mermaid
flowchart LR
  CLI[CLI composition] -->|start, exec, stop, report| Capsule[Capsule session API]
  CLI -->|Node activation adapters| Capsule
  Capsule --> Manager[Detached Capsule manager]
  Manager -->|resolve system| Catalog[Catalog]
  Manager -->|acquire and clean up| Sandbox[Sandbox]
  Manager -->|prepare commands| Driver[Driver]
  Sandbox -->|activation mounts and OTLP routing| Participants[System participants]
  Sandbox --> Collector[OTel collector]
  Participants -->|runtime spans| Collector
  Manager -->|session, activity, progress| Records[Retained experiment records]
  Collector -->|retained observations| Records
  Records --> Report[Redacted report document]
  Report -->|provider owned by CLI| Server[Report server]
```

The main flow is:

1. [`startCapsule()`](src/session/start.ts) admits a session record, starts a detached
   manager, and follows retained progress until startup reaches a terminal state.
2. The manager loads `blackbox.config.yaml` through the
   [Catalog](../catalog/README.md), resolves one system into a sandbox plan, and asks
   the [Sandbox](../sandbox/README.md) to acquire only that plan's Compose resources.
3. Caller-supplied runtime activation adapters are converted into participant mounts
   and environment settings. The CLI currently supplies the Node adapters; Capsule
   depends only on the instrumentation activation contract.
4. Sandbox starts the packaged [OTel collector](../otel-collector/README.md), routes
   participant telemetry to it, and exposes its control endpoint. Capsule verifies
   required instrumentation activation before checking application readiness.
5. `execCapsule()` and `execCapsuleInteractive()` send activity requests to the
   manager. Raw commands run on the host; catalog drivers prepare traced host or
   participant-container commands. Outcomes, propagation status, bounded output,
   and activity root spans are retained with secret-aware redaction.
6. `reportCapsule()` validates the retained session, activity, progress, and
   observation artifacts, then projects one redacted `CapsuleReportDocument`. JSON,
   HTML, and served views are presentations of that document, not replacements for
   the retained evidence.

## Lifecycle Ownership

- The calling process admits the session and launches the manager. Progress sinks are
  presentation only; retained `progress.json` is authoritative even in silent mode.
- The detached manager owns the live Sandbox handle and its local socket. It
  serializes execution and stop requests, records state transitions, and requests
  cleanup. Startup failure cleans an acquired sandbox; stop retries cleanup after a
  recoverable manager failure.
- Sandbox owns Docker Compose acquisition, resource inspection, and bounded cleanup.
  Catalog owns configuration validation and resolution. Capsule coordinates both but
  does not absorb their responsibilities.
- The CLI owns flags, terminal rendering, runtime-adapter selection, export paths,
  and report-server composition. Capsule does not depend on the CLI or report server.
- A recorded `running` state is lifecycle history, not a manager heartbeat. Recovery
  uses process and socket-instance checks before reconciling a dead manager or
  cleaning resources.

Each session is retained below:

```text
.blackbox/experiments/capsule-<session-id>/
├── session.json       # lifecycle, ownership, resources, readiness, cleanup
├── activities.json    # admitted and completed execution activities
├── progress.json      # versioned startup progress document
└── sandbox/           # Sandbox records and collector telemetry storage
```

Session, activity, progress, and report schemas live in [`schema/`](schema/). Readers
validate identities and persisted shapes before projection. Reports redact known
credentials, sensitive arguments and output, environment values, and private IPC
paths; that redaction is a boundary, not a claim that arbitrary application payloads
can never contain secrets.

### HTTP mock history

For systems with [HTTP mock bindings](../mocks/README.md), the manager samples
calls after commands, on inspection, before changing rules and before shutdown.
A successful reset clears the live rule and journal. Capsule retains the previous
calls and marks the reset in the same history. Export a stopped session with
`blackbox capsule report <session-id> --json` to write both JSON and HTML.

The **HTTP mocks** section and `mocks.dependencies` show the named definitions,
matched calls, mismatches, resets and unavailable samples. These observations
do not verify the application's behavior. The manager retains the first eight
dependencies in catalog order and the latest 100 events per dependency.
`omittedDependencies` counts other bindings. `omittedEvents` counts discarded
history entries. `omittedCalls` counts observed calls missing from the retained
history, including provider omissions. Those counts can overlap. A failed sample
cannot establish how many calls occurred.

Mock history stores allowlisted request metadata and response statuses only.
Mismatches use `[unmatched]` in place of the requested path. Keep secrets out
of definition names and literal route paths, which are visible in reports.

## Maintainer Map

| Area                      | Start here                                                                                                   | Responsibility                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Public workspace contract | [`src/index.ts`](src/index.ts)                                                                               | Session operations, observation reads, report projection/rendering, registry, schemas, and types                |
| Session client            | [`src/session/`](src/session/)                                                                               | Admission, manager launch, IPC operations, validation, and failed-manager recovery                              |
| Manager orchestration     | [`src/manager/`](src/manager/)                                                                               | Catalog resolution, Sandbox acquisition, instrumentation verification, telemetry wiring, execution, and cleanup |
| Driver execution          | [`src/execution/`](src/execution/)                                                                           | Driver preparation, host/container execution, interactive control, output retention, and redaction              |
| Retained truth            | [`src/records.ts`](src/records.ts), [`src/progress/`](src/progress/), [`src/persistence/`](src/persistence/) | Atomic writes plus strict decoding of session, activity, and progress artifacts                                 |
| Reports                   | [`src/reporting/`](src/reporting/)                                                                           | Read-only observation projection, redaction, serialization, and standalone HTML rendering                       |

When an integration changes, keep the port boundary in
[`src/manager/ports.ts`](src/manager/ports.ts): production uses the Node-backed
Catalog, Sandbox, and collector-runtime ports, while manager tests substitute those
ports without Docker.

## Validate A Change

From the repository root after `pnpm install --frozen-lockfile`:

```sh
pnpm --filter @suites/blackbox-capsule lint
pnpm --filter @suites/blackbox-capsule build
pnpm --filter @suites/blackbox-capsule test
pnpm exec prettier --check packages/capsule/README.md
```

These package checks do not prove the Docker-backed journey or cleanup behavior. Use
the repository's dedicated Capsule Bash E2E workflow when that integration evidence
is required; do not infer it from a green unit-test process.
