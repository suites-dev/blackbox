# Operate the security gates

GitHub CodeQL and repository protections are active. Additional automatic PR
workflows are prepared on the implementation branch and must be published before
they can run. This commit on `main` contains policy documents only. Contributors
will not need local scanner commands or provider credentials.
[SECURITY.md](../../SECURITY.md) defines the engineering requirements and private
reporting route. The table below describes the checks once their setup is published.

## Checks and enforcement

| Control                                        | Runs where                                                                          | Blocks on                                                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| GitHub CodeQL, extended query suite            | GitHub-managed default setup; protected/default branches, PRs to them, weekly scans | Medium-or-higher security alerts and errors through the code-scanning ruleset                        |
| Dependency audit                               | Every PR; pushes to `main`/`release/**`; daily on the default branch                | Any undispositioned advisory in workspace or `e2e/sut` lockfiles, including development dependencies |
| GitHub dependency review                       | Every PR                                                                            | Newly introduced vulnerable dependencies, low severity and above                                     |
| Semgrep community engine with repository rules | Every PR; protected-branch pushes; daily                                            | Explicit wildcard listeners, shell execution patterns, disabled TLS checks, dynamic evaluation       |
| Gitleaks                                       | Every PR; protected-branch pushes; daily                                            | Secrets in reachable Git history; output is redacted                                                 |
| GitHub secret push protection                  | Pushes                                                                              | Supported credential patterns before they enter the repository                                       |
| Snyk Code and Snyk Open Source                 | Native GitHub integration after enrollment below                                    | Source-code vulnerabilities and dependency vulnerabilities                                           |

Snyk is selected but is not connected yet. Do not describe it as active until its
checks have run on a real PR. GitHub CodeQL is already configured with extended
queries and the remote-and-local threat model. Local-source modeling depends on
language support; the negative tests and targeted Semgrep rules remain necessary.
Pattern-based rules cannot prove that dynamic hosts, authorization, or sanitization
are safe. Review those paths and their runtime tests explicitly.

The `Security Gate` job fails if an applicable scanner fails, is cancelled, or is
unexpectedly skipped. CodeQL has a separate native ruleset gate; a successful
analysis job does not mean there are no findings. Do not put secrets in PR workflows,
run untrusted PR code with `pull_request_target`, or grant scanners write access
without a concrete need. The title-only `pull_request_target` workflow never checks
out or executes PR code. External Actions use maintained major-version tags by
owner policy. Their mutability is an accepted risk; review and dismiss the resulting
CodeQL findings explicitly rather than suppressing them.

## Connect Snyk's free OSS program

1. A maintainer applies at [Snyk's Secure Developer Program](https://snyk.io/open-source/).
   Confirm eligibility: the project must not have corporate backing. The program
   requires a Snyk link in the README and project website and permission to display
   project branding. Wait for acceptance before claiming sponsorship or unlimited
   scans. The ordinary Free plan has limits and is not the OSS program.
2. In the approved Snyk organization, connect the
   [GitHub Cloud App](https://docs.snyk.io/developer-tools/integrations/scm-integrations/organization-level-integrations/github-cloud-app).
   Grant repository access only to `suites-dev/blackbox`, then import it. Keep
   authorization in Snyk/GitHub; no API token is needed in PR jobs or this repository.
3. Enable **Snyk Code** and **Snyk Open Source**. Import the root pnpm workspace and
   the standalone `e2e/sut/package.json` with its npm lockfile. Include development
   dependencies. Verify that pnpm's workspace and catalog dependencies are resolved
   and all ten packages appear in the dependency coverage, rather than accepting
   a successful scan of only the root manifest. Track both `main` and each supported
   `release/**` branch; do not assume an import follows the GitHub default forever.
4. Enable PR checks for both products on every new PR and update. Set the lowest
   available severity threshold and disable the option to fail only when a fix
   exists. Enable recurring scans and dependency fix PRs, without auto-merge.
5. Run a real PR, including a fork PR, to verify both products report results on the
   latest revision. Record the actual check names and owning GitHub App ID. Add
   them to `required_status_checks` in
   `.github/security/branches.ruleset.json` on the CI setup branch and apply it
   to GitHub. Do not guess context names or use a credential-dependent job that
   silently skips fork contributions.
6. Confirm a failing scan prevents merge and a clean scan passes. Review the full
   baseline before releasing; checking only newly introduced findings does not
   remediate the existing vulnerability backlog. Recheck coverage after adding a
   package, lockfile, release branch, language, or Docker image.

The account-side handoff needs the approved Snyk organization slug and GitHub App
installation. Never send an API token in chat. Add the agreed sponsorship link
after program acceptance; a repository file cannot enroll the project or turn on
Snyk's native PR checks by itself.

## Maintain GitHub protection

The active [branch ruleset](https://github.com/suites-dev/blackbox/rules/24018446)
covers `main`, the default branch, `release/*`, and nested `release/**/*`. It
requires signed commits, one independent code-owner approval, fresh approval after
the latest push, resolved discussions, up-to-date required checks, and CodeQL
findings below the configured threshold. It prevents deletion and force pushes;
there are no standing bypass actors. Existing Code Quality and automatic Copilot
review rules are retained. Owners are `@omermorad` and `@qballer`.

Required Actions checks are `CI Gate`, `E2E Gate`, `Validate PR title`, and
`Security Gate`, bound to the GitHub Actions App. A new release branch may be
created from a reviewed commit; subsequent changes require PRs. The [tag ruleset](https://github.com/suites-dev/blackbox/rules/24043163) prevents
updates and deletion of `v*` release tags. See [releasing.md](releasing.md).

The desired settings are prepared under `.github/security` on the CI setup branch;
they are excluded from this documents-only commit. Changing those JSON files does
not change GitHub automatically. From a checkout containing that configuration,
after independent review, an administrator applies it and checks the live state:

```sh
gh api repos/suites-dev/blackbox/rulesets/24018446 --method PUT --input .github/security/branches.ruleset.json
gh api repos/suites-dev/blackbox/rulesets/24043163 --method PUT --input .github/security/tags.ruleset.json
gh api repos/suites-dev/blackbox --method PATCH --input .github/security/repository.settings.json
gh api repos/suites-dev/blackbox/code-scanning/default-setup --method PATCH --input .github/security/codeql.settings.json
```

Private vulnerability reporting, Dependabot alerts/security updates, read-only
default workflow tokens, and prevention of Actions approving PRs are enabled.
Repository settings remain administratively editable, so review GitHub's audit
history after any emergency exception. Never leave a temporary bypass in place.

The workflow files must be present in the PR for the new required checks to run.
Scheduled scans and community-health discovery require these files on the default
branch. A `[skip ci]` commit does not satisfy required checks and can leave them
pending; normal protected-branch work must let the gates run.

`main` initially contains no application workspace. The security bootstrap must not
be mistaken for promoting the alpha implementation: package CI becomes runnable
there when the application and its test harness are integrated. Keep the full setup
on the active release branch as well, including its local composite actions and
evidence scripts. Do not disable checks to conceal a missing application baseline.

## Handle findings and keep scanners current

The workspace audit fails closed on scanner errors, malformed output, unknown
advisories, and disposition drift. A temporary local patch disposition records one
exact advisory, package version, patch digest, owner, review date, expiry, evidence,
and removal condition under `.github/security/audit-dispositions.json`. The audit
accepts it only while the registry still reports no fixed release and the mandatory
semantic regression passes first. A clean scan makes a remaining disposition fail
as stale. Adding or broadening a disposition requires independent maintainer review
under the protected-branch rules; CI acceptance is not that approval.

The initial workspace audit on 2026-09-26, before adding release tooling, found
55 advisories: 2 low, 20 moderate, and 33 high. This is a baseline observation,
not a fixed current count or a clean bill of health. Required audits intentionally
remain failing until vulnerable dependencies are fixed. Triage runtime dependencies
first, then build/test tooling; do not hide the backlog with an ignore list.

Review scanner and dependency updates weekly. Semgrep and Gitleaks are pinned in
`.github/workflows/security.yml` on the CI setup branch; update Gitleaks's checksum
alongside its version. Semgrep's positive and negative rule fixtures run before
each scan. Verify a new rule catches the unsafe example and accepts the safe one.
Audit provider permissions, owners, supported release branches, and alert coverage
at each release. Treat scanner outages as a blocked check, never a success.

For a suspected leak, rotate the credential first, investigate exposure, and follow
the private incident process. Do not just remove the current line: history and
published artifacts may still contain it. Follow the false-positive review process
in [SECURITY.md](../../SECURITY.md) for a narrow, justified exception.

## Withdrawn cache advisory disposition

The November 2026 dependency consolidation removes the scanner exception for
[GHSA-ch52-4w7c-c8xp](https://github.com/advisories/GHSA-ch52-4w7c-c8xp).
GitHub withdrew that advisory on October 28, 2026 because it was not a valid
vulnerability. The current scanner no longer reports it, so retaining the
exception would violate the clean-audit stale-disposition gate. This is a
withdrawal-based reassessment, not an extension of the expired exception or a
claim that an upstream release fixed the withdrawn advisory.

The pinned `http-cache-semantics@4.3.0` local patch and its nine semantic
regression tests remain in place. Removing those behavioral protections requires
a separate upstream behavior assessment; no new advisory is dispositioned here.

## Patched matcher compatibility

The workspace pins advisory-fixed `glob@14.0.6` and `minimatch@11.0.10`.
Lerna 10.1.1 uses the supported named matcher API; its maintainer Node minimum
requires Node 22.22.2. Import-x 4.16.2 still imports the removed `makeRe` API,
so a pinned local patch uses `Minimatch.match` for the same allow/forbid rule.
`scripts/security/import-x-minimatch.test.mjs` exercises both ESM and CommonJS
entrypoints and proves allowed imports remain allowed and forbidden imports
remain errors. Remove that compatibility patch after an upstream plugin release
supports the fixed matcher API and passes these regression tests.

Workspace overrides are not published with Blackbox packages. A clean workspace
audit therefore does not establish a clean public npm consumer graph. In
particular, the current oclif and Testcontainers parent ranges can still select
older matcher/archive dependency majors. Verify upstream parent releases and an
installed consumer graph before publication; this consolidation does not claim
those public graphs are fixed or that the vulnerable functions are reachable.

## Maintainer release dependencies

Use a fresh checkout and `pnpm install --frozen-lockfile` to validate these changes.
An incremental pnpm 9 install may leave the previous initializer reachable via
hoisted links. If the absence check fails, use a new checkout and check for
ambient modules. Keep the original working tree intact.

- Lerna 10.1.1 still provides list, version and publish. The local patch disables
  `lerna create` before initialization. An exact parent override removes its
  unused `init-package-json` dependency and the affected `promzard` path
  ([advisory](https://github.com/advisories/GHSA-fc4x-77cm-c82f)). No audit
  disposition applies. Restore scaffolding only with a fixed upstream graph.
- Exact parent overrides select semver 7.8.6 for Nx and Lerna and tar 8.2.3 for
  Lerna and pacote. The pacote 21.5.1 patch adapts tar 8's web streams and drains
  the full input for integrity verification. Both npm run-script versions use
  node-gyp 13.2.0 for native tar 8 support, including a major upgrade from 12
  on the older path. Use Node 22.22.2 on the 22.x line, as required by both
  Lerna and node-gyp. Recheck any native build tooling when updating this graph.

Remove each override or compatibility patch as its upstream parent supports the
fixed versions. Verify the frozen graph with `pnpm test:security`,
`node scripts/security/audit-workspace.mjs`, package discovery and the
[release preview](../../.github/workflows/release-preview.yml). The security tests
exercise the pinned Lerna packer, offline archive round trips, rejection of a
late integrity mismatch and the disabled command. No publishing is required.
