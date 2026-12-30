# `@suites/blackbox`

The default Blackbox composition: core modules and the portable `$blackbox` agent
skill. Install `@suites/blackbox-cli` explicitly for the `blackbox` command, then
add execution adapters only when you need them.

## Install

This package is prepared for the alpha release but is not published to npm yet.
Until it is released, use the [source installation](../../docs/installation.md#build-from-source).
The release installation model is:

```sh
npm install --save-dev @suites/blackbox@next @suites/blackbox-cli@next
```

Prereleases use the `next` distribution tag. Use your project's package manager
and compatible Blackbox versions. Node 22.15+
is required; Docker is needed for Compose-backed execution, not skill installation
or static discovery. Install integrations separately when needed; see
[installation](../../docs/installation.md).

| Included dependency          | Responsibility                                           |
| ---------------------------- | -------------------------------------------------------- |
| `@suites/blackbox-cli`       | Generic command host and module composition              |
| `@suites/blackbox-skills`    | Package-neutral registry and project-local skill copying |
| `@suites/blackbox-catalog`   | Project topology, validation, and Catalog skill          |
| `@suites/blackbox-discovery` | Discovery skill and its executable investigation helpers |

This package has no `bin` or launcher. Although CLI is a runtime dependency,
declare it directly in your project to expose its command through the package
manager; do not depend on transitive binary hoisting.

Integrations are not dependencies of this package. They own the runtime packages
they need, and installing the main package alone does not install them. See the
[integration choices](../../docs/installation.md) before adding one.

## Start with the agent skill

From the target project, use its installed executable (for example,
`pnpm exec blackbox`):

```sh
blackbox --help
blackbox skills list --json
blackbox skills install blackbox --codex --gitignore
```

The base installation lists `blackbox`, `catalog`, and `discovery`. The last command
copies only `blackbox` into `.agents/skills/blackbox/`. Select `--cursor` for that
same location or `--claude` for `.claude/skills/blackbox/`. `--gitignore` is optional
and adds only successful skill destinations. Once the host discovers the copy,
invoke `$blackbox` in Codex; it explains the product and routes to available
specialists. The installer does not refresh the host.

Copy specialist skills separately when wanted:

```sh
blackbox skills install discovery --codex
blackbox skills install catalog --codex
# Available only when @suites/blackbox-capsule is selected and installed:
blackbox skills install capsule --codex
```

Package installation and skill copying are different operations. The command
never downloads missing packages. Rerun after upgrading packages to update
unmodified copies; locally edited copies are preserved as conflicts. See
[agent skills](../../docs/agent-skills.md) for records, versions, and all outcomes.

## Discover infrastructure before running services

With the Blackbox, Discovery and Catalog skills available, try this request.

> Use Blackbox to discover and prepare this repository for testing.

Expect a [coverage summary and per-scope checks](../discovery/skills/discovery/references/preparation.md)
even if the repository already has tests. Preparation can identify missing
inputs and propose operational probes without executing a business scenario.
For [behavior verification](skills/blackbox/references/onboarding.md#behavior-verification),
specify the expected behavior and authorize the relevant live work.

Install the Discovery skill as shown above. From the project root, try its
[example](../discovery/skills/discovery/examples/infrastructure.v1.json).

```sh
blackbox discovery validate .agents/skills/discovery/examples/infrastructure.v1.json --json
```

Expect exit 2. The example has an unresolved fixture token. Ask `$discovery`
to trace your subsystem's startup dependencies, document evidence and write
`.blackbox/discovery/inventory.json` using the [inventory guide](../discovery/skills/discovery/references/infrastructure-inventory.md).
Validate it independently or compare with an explicit entry in your root
`blackbox.config.yaml`. Replace `checkout` with that entry's name.

```sh
blackbox discovery validate .blackbox/discovery/inventory.json
blackbox discovery validate .blackbox/discovery/inventory.json --entry checkout --json
```

The comparison checks service names in both directions and the existence of
the ordered Compose files. Exit 0 means static validation passed, 1 means input
or usage is invalid, and 2 indicates blockers. Runtime remains unverified.

For a catalog-wide check, save one inventory per declared entry as
`.blackbox/discovery/<entry>.json` using the exact entry key. Run both checks.

```sh
blackbox catalog validate --json
blackbox discovery check --json
```

Missing or unmatched inventories block the aggregate check. Validate existing
custom paths separately. A successful check covers declared entries only. Compare
the catalog with workspace evidence before claiming repository coverage.

Each entry in the aggregate result includes `declaredCapabilities`. It counts
activation references on entrypoint and application participants, project
drivers, drivers declaring W3C trace context, and mock declarations. The catalog
startup check covers HTTP status. Resolve diagnostics before following the
entry's review suggestion. A missing declaration leaves support unknown.
Installed adapters, trace delivery, safe substitution and meaningful readiness
need separate checks.

## Composition and public exports

`package.json` installs the core dependencies. The `blackboxModule` ESM export
explicitly activates Catalog, Discovery, and Skills. The separately installed CLI
discovers this composition from the consumer's dependencies. Third-party modules can use the same
[module contract](../cli/README.md#contribute-a-module).

| Public export                                   | Content                                        |
| ----------------------------------------------- | ---------------------------------------------- |
| `@suites/blackbox` or `@suites/blackbox/module` | `blackboxModule` composition descriptor        |
| `@suites/blackbox/skills`                       | `skillModule` and `blackboxSkill`              |
| `@suites/blackbox/skills/blackbox`              | The same skill descriptor for direct consumers |

Resolve portable content through `blackboxSkill.source`, not guessed filesystem
paths. This package owns `skills/blackbox/`; the generic Skills package owns no
concrete skills. Integration APIs remain in their owning packages; see the
[installation guide](../../docs/installation.md) for package choices.

## Validate

After a frozen workspace install and `pnpm build`, from the repository root:

```sh
pnpm --filter @suites/blackbox test
pnpm test:e2e:skills
```

The packed test installs the main package and CLI as direct dependencies and checks
CLI executable ownership, the absence of a main-package launcher, default commands
and skills, all host destinations, and absent integrations. Registry-consumer E2E
lanes add explicitly selected integrations.
