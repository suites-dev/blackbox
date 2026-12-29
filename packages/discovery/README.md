# `@suites/blackbox-discovery`

Discovery owns the portable Discovery skill and its executable audit, boundary
and permission helpers. It depends on the generic Skills contracts, not on Capsule
or Catalog.

## Install the instructions

Select this package alongside `@suites/blackbox-cli` and
`@suites/blackbox-skills` in your project's dependencies, then run:

```sh
blackbox skills list --json
blackbox skills install discovery --codex --gitignore
```

The command copies [the complete skill](skills/discovery/SKILL.md) to
`.agents/skills/discovery`, preserving relative references. Omit `--gitignore`
to commit the copy. Rerun after upgrading the package; user edits are conflicts,
never silently replaced. See [installation details](../../docs/agent-skills.md).

Catalog and Capsule are optional integrations, not automatic dependencies.
Missing packages contribute no skills. Discovery completes applicable static work
and explains unavailable live stages instead of claiming they ran.

## Static infrastructure discovery

Follow the [inventory guide](skills/discovery/references/infrastructure-inventory.md)
to turn pinned repository evidence into a [v1 JSON document](skills/discovery/schemas/infrastructure.v1.json).
The [example](skills/discovery/examples/infrastructure.v1.json) records unresolved
fixture authentication explicitly. Keep secrets and raw values out of the document.

Use `parseInfrastructureInventory` for JSON text or `validateInfrastructureInventory`
for an already parsed value. Both return an `InfrastructureInventory` or throw
`InfrastructureInventoryError`. Prefer the text parser to detect duplicate keys.
A structurally valid partial document can still contain blockers.

The [main distribution](../blackbox/README.md#discover-infrastructure-before-running-services)
contributes `blackbox discovery validate` and catalog comparison to the CLI.
Standalone Discovery provides the skill and validators without requiring Catalog.

## Check the declared catalog

From the project root, run `blackbox discovery check --json` with the main
distribution and CLI installed. Omit `--json` for a short human report.
Only this command pairs each entry in `blackbox.config.yaml` with
`.blackbox/discovery/<entry>.json`. For example, `checkout` maps to
`.blackbox/discovery/checkout.json`. The command reads files without moving
them. Existing paths still work with `blackbox discovery validate FILE --entry NAME`.

| Exit | Status    | Meaning                                                                                                              |
| ---- | --------- | -------------------------------------------------------------------------------------------------------------------- |
| 0    | `valid`   | Every declared entry passes its static comparison and no extra inventory remains.                                    |
| 1    | `invalid` | Correct invalid arguments, malformed inputs, unsafe paths or exceeded limits first.                                  |
| 2    | `blocked` | Resolve a missing catalog, missing or extra inventory, unmet prerequisite, missing Compose file or service mismatch. |

Entries appear in sorted key order with at most six diagnostics each.
Check `omittedDiagnostics` and rerun the explicit validator for details.
`unmatchedInventoryCount` counts extra JSON files without printing their
names or reading their contents. A null count means pairing could not run.
Only use public identifiers in the catalog. The command prints safe entry
keys and document digests. A digest establishes byte identity only.

Use 1–64 entries, at most 64 Compose files per entry and no more than 256
direct children under the discovery directory. Keep the catalog and each
inventory within 1 MiB. Symlinks and special files are invalid. Match spelling
and case exactly, with a lowercase `.json` suffix. Keys start with an ASCII
letter or digit, use only letters, digits, dots, underscores and hyphens and
fit in 128 characters. Avoid trailing dots, device names and case collisions.

Earlier audits can occupy nested directories. The check reports
`nested-directory` and continues checking direct inventory files without
descending. This blocks exit 0. Preserve the audits in place and recheck
in a separate working copy containing only top-level inventory files in
`.blackbox/discovery/`.

The scope is `declared-catalog`. Both `repositoryCoverageVerified` and
`runtimeVerified` are always false. Review sources independently for missing
systems, unsupported paths, evidence accuracy and actual activation. The
command never renders Compose, starts services or verifies health.

## Public ESM exports

| Export                                                     | Contract                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------- |
| `@suites/blackbox-discovery`                               | Domain types and pure executable helpers                   |
| `@suites/blackbox-discovery/skills`                        | `skillModule` contribution and `discoverySkill` descriptor |
| `@suites/blackbox-discovery/skills/discovery`              | Same descriptor for direct skill consumers                 |
| `@suites/blackbox-discovery/schema/infrastructure.v1.json` | JSON Schema for the static infrastructure inventory        |

Consumers resolve content through `discoverySkill.source`, never by guessing
package internals. The CLI loads `skillModule` only when the package is selected;
its TypeScript augmentation alone does not register anything at runtime.

The main `@suites/blackbox` package includes Discovery by default. Discovery is a
skill/domain provider, not an empty oclif plugin. Its Catalog and Capsule skill
integrations remain optional: listing a route does not install or activate it.

## Executable helpers

```ts
import { validateAudit } from '@suites/blackbox-discovery';

const result = validateAudit(auditDocument, receiptDocument);
if (result.kind === 'rejected') {
  console.error(result.diagnostics);
}
```

`validateAudit` validates the bundled schemas, evidence graph and receipt links.
Acceptance is explicitly `structure-and-receipt-links-only`, not authenticated
runtime proof. `validateInspectorResult` checks inspector fragments.
`proposeBoundary` and `dependencyClosure` conservatively retain required
prerequisites; they do not prove behavioral equivalence. `authorize` checks
action/scope/time against caller-authenticated approvals; it grants no authority
by itself.

No Discovery command executes experiments, normalizes receipts or authenticates
provenance. Capsule execution remains in the Capsule package.

## Validate

```sh
pnpm --filter @suites/blackbox-discovery lint
pnpm --filter @suites/blackbox-discovery test
```
