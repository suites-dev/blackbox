# Static infrastructure inventory

Use this route when a user needs to know what a subsystem requires to start or
serve a request. It works before any tests exist. The agent reads repository
evidence and writes the inventory. The CLI checks that document.

## Pick a scope

For [repository preparation](preparation.md), map the workspace first. For
each scope, choose an operational check such as a process answering its own
health endpoint. Distinguish startup dependencies from dependencies first needed
for an order. Record separate inventories for different scopes. If the request
spans two repositories, pin each checkout independently and connect their nodes
in one inventory for the selected outcome. Record inaccessible sources as gaps.
Never fetch remote state, load credentials, execute project code, start services
or apply infrastructure during this pass.

## Build the document

Read the [v1 schema](../schemas/infrastructure.v1.json) and
[partial example](../examples/infrastructure.v1.json). Use stable IDs in each
map. Write strict UTF-8 JSON at an approved project-relative path such as
`.blackbox/discovery/inventory.json` for an individual check. For catalog-wide
preparation use `.blackbox/discovery/<entry>.json` per entry. Preserve existing work.

1. Pin each repository by owner, name and full commit. Trace manifests and
   lockfiles, build contexts, startup commands, migration jobs, readiness
   handlers, configuration readers, network clients and teardown code. Check
   claims against repository-relative paths and precise locators at that commit.
   Record source facts separately from inferences with `basedOn` references.
   Keep unresolved evidence in `unresolvedEvidenceIds`.
2. Inventory processes as participants, other infrastructure as resources and
   outside services as external services. Classify ownership, lifecycle and
   management separately. Map a local service to its exact Compose service name.
   Use `null` for an unbound resource or external service. Record bootstrap and
   readiness for each participant. A dependency in a lockfile alone cannot
   establish that a process runs or owns a database.
3. Draw each `requires` edge from consumer to dependency. Identify phase,
   protocol, necessity, condition and purpose. A payment API might be necessary
   for behavior during execution while a database might be mandatory for
   operation at startup. Trace conditional calls to their actual guards.
4. Record each input's consumers, roles, value type, sensitivity, necessity,
   phase, availability and resolution. Link edges to their input via
   `bindingId` when known. Use symbolic references only. Never copy credentials,
   input values, connection strings, environment dumps or source excerpts.
   A sample configuration alone cannot prove a secret is available. Every
   endpoint resolution must match the consumer and target of a bound edge.
   A mandatory startup operation needs a present startup input. A null
   `bindingId` leaves it blocked unless the managed, Capsule-owned target has
   a service name and `fixedBindingEvidenceId` cites a source in that edge's
   evidence from the consumer repository. Use this only when the code proves a
   fixed local destination. It grants no authority to substitute a dependency.
   For a missing optional input used only by optional execution behavior, keep
   `resolution.kind` as `unknown` and link the behavior edge. Document the
   guard in source evidence. Do not invent a default to unblock the check.
5. Keep coverage `partial` when evidence is missing or ambiguous. State the
   smallest next check for each gap. Only mark `reviewed` after checking the
   selected scope and resolving required inputs against evidence.

## Validate from the project root

With the main Blackbox distribution and CLI installed, run either command.

```sh
blackbox discovery validate .blackbox/discovery/inventory.json
blackbox discovery validate .blackbox/discovery/inventory.json --entry checkout --json
```

Replace `checkout` with the selected catalog entry. Omit `--entry` to leave the
catalog untouched. An explicit comparison checks service names in both directions
against participant services in root `blackbox.config.yaml` and verifies that
each ordered Compose file exists. Keep files inside the project without symlinks.
The JSON and catalog documents each have a 1 MiB limit. This comparison does
not render Compose, confirm ports, inspect secret stores or verify source claims.
A well-formed revision can be fabricated. Check every pin against the actual
checkout and verify that each locator supports its assertion.

- Exit 0 means static checks passed for the supplied document.
- Exit 1 means usage or inventory input is invalid. Correct the document first.
- Exit 2 means the document was accepted with blockers. Resolve missing
  prerequisites or catalog drift and rerun. The bundled example intentionally
  exits 2 because fixture token availability is unresolved.

Diagnostics number map entries from 1 by sorted key and Compose files from 1
in declaration order. Match positions locally without posting raw values.
Return the scope, coverage, unresolved questions, catalog comparison status and
the next evidence needed. Runtime remains unverified for every result.
