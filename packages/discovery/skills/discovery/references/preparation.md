# Repository preparation

Use this route when the user asks to discover or prepare a repository for testing
without specifying a business behavior. Cover the requested workspace, including
systems outside the default start script, existing tests and catalog. Provision
selectively, only with [permission](permissions.md). Keep scenario-specific
fixtures, business actions and expected effects for a later accepted spec.

## Account for the workspace

1. Follow [repository inventory](../skills/repository/SKILL.md). Compare workspace
   members, packages, build and start commands, Compose profiles, deployments,
   test harnesses and existing catalog entries. Trace how each runnable component
   is selected. Separate active configurations from alternatives, examples and
   templates. An import alone does not establish a running service.
2. Return a coverage table in the summary. Give each candidate system, subsystem
   or variant a row with its source path and locator, selection condition, scope
   decision (included, excluded or unresolved), reason, proposed entry and next
   check. Call out inaccessible paths, other repositories and omitted assets.
   A missing file in a filtered projection leaves the source fact unknown.
   Explain exclusions and keep unsupported scopes visible. Never invent a
   readiness endpoint to fit the catalog.
3. Record each repository identity and full commit from trusted checkout or
   operator metadata. A missing revision blocks the affected inventory. Keep
   the source findings, request the exact pin and continue independent work.
   Never submit placeholder commits, guessed pins or an example as evidence.
   Report which facts depend on the missing source or revision.

## Prepare each included scope

- Group participants into reusable systems and selectable subsystems according
  to the capability being prepared. An API and a worker may use the same store
  and require different readiness checks. Account for both even when only one
  will be started. Preserve existing assets and reconcile conflicts before edits.
- Trace directed integration points. Record consumer, destination, transport,
  binding, phase, condition, source evidence and uncertainty. Explain synchronous
  calls and asynchronous handoffs in the summary. For a queue, map producer and
  consumer dependencies on storage separately. Entry, exit and internal roles
  depend on the selected boundary. Include scheduled and CLI starts. A readiness
  URL alone does not identify a business interface.
- Check build outputs, paths and mounts, input sources, required bindings,
  migrations, initial application state, isolation, reset and teardown. Separate
  ownership, management and lifecycle. Record names and references only for
  secrets. Block a missing required mock binding before traffic. Never fall back
  to the real provider.
- Follow the [inventory guide](infrastructure-inventory.md) for each scope.
  With write permission and the Catalog skill, maintain root
  `blackbox.config.yaml` and reuse ordered Compose files in place. Put new
  Compose inputs under `.blackbox/catalog/`. Keep coverage notes outside
  closed schemas. Preserve partial inventories and use the [audit](../skills/audit/SKILL.md)
  for limitations and next actions.
- Define a bounded operational probe for each capability, its expected result
  and how to verify the component's identity. A responding port cannot confirm
  a usable database schema or an active worker. Identify relevant instrumentation
  and activation assets. For Node participants check whether the runtime
  integration is installed. Report missing support explicitly. Claims requiring
  observation need a fresh signal from the actual participant.

## Decide what the first operational probe needs

- **Entry and dependencies.** The catalog readiness path checks HTTP status at
  startup. Plan a safe probe with a specific response and an independent witness
  for each required dependency. For example, verify a schema read separately
  from the API response. Keep the result unverified until observed.
- **Client and driver.** Reuse a client that can issue the probe. If you need a
  project driver to supply a mapped address or trace context, name its target and
  carrier. An empty driver map is valid. A driver declaration cannot establish
  that trace context reached the application.
- **Observation.** Inspect each application runtime and its activation reference.
  For Node, check installed help for `blackbox inst install --help` before
  proposing the separate Node integration. Check other runtimes against their
  own available adapters. A missing reference means undeclared. Report absent
  support as a blocker for claims that require it. Never install automatically.
- **External services.** Check which outbound connections the probe can trigger.
  For a required substitute, verify the consuming participant, endpoint override
  and isolated destination before any traffic. A mock declaration cannot prove
  substitution. If the connection is inactive, cite why no mock is needed.

Example handoff for a scope with a known HTTP path and no activation reference:
“Catalog valid. Readiness unverified. The API needs a database read witness.
Trace verification is blocked because the installed kit lacks the required
runtime adapter. Review that integration before a live probe.” Only report
missing support after checking the installed kit.

## Return deterministic feedback

Run [static preflight](../skills/preflight/SKILL.md). Check installed help before
using commands. For each catalog entry, replace `ENTRY` with its exact safe key.
The aggregate check expects one matching `.blackbox/discovery/ENTRY.json`.
Pass paths and keys as separate arguments. Missing or unmatched inventories
block the aggregate check. Preserve custom paths and validate them individually.
If the catalog is unavailable, omit `--entry` and report the gap. Keep audit
documents separate from these inventories, as described in the [audit contract](audit-contract.md).

An older workspace may keep audits under `.blackbox/discovery/<audit-id>/`.
A `nested-directory` diagnostic leaves that area unexamined. The aggregate
still checks direct inventory files. Keep those results and report the gap.
Preserve existing evidence. Review the layout with the owner before moving
anything. Never follow symlinks or assume a folder contains only audits.

```sh
blackbox catalog validate --json
blackbox discovery validate .blackbox/discovery/ENTRY.json --entry ENTRY --json
blackbox discovery check --json
```

Run the aggregate check once on the final files. If unavailable, report that gap
and keep the individual results. Confirm the JSON result kind before interpreting
an exit code. Report invalid input (exit 1) and blocked
prerequisites (exit 2) separately for discovery commands. Exit 0 means static
consistency only. The aggregate checks declared entries. Compare the coverage
table against repository evidence independently to expose missing scopes.

Read each entry's `declaredCapabilities` as catalog declarations only. The
participant number in its review is one-based across all participant keys in
sorted order. Resolve any diagnostics first. The counts alone cannot determine
what a probe needs or whether a declared capability works.

Return checked paths, command exits, diagnostics and the smallest next action
per gap. Report unresolved prerequisites as blocked, skipped checks as unverified
and static results with `runtimeVerified: false`. Preserve the audit even if
blocked. Stop unless live checks are separately authorized. For approved probes
use the available Capsule skill, verify cleanup and retain session evidence.
