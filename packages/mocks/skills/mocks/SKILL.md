---
name: mocks
description: Bind a local HTTP dependency, choose responses and inspect calls in Capsule or Playwright.
---

# Exercise an outbound HTTP dependency

Use Node 22.22.2 or later, Docker Compose and a trusted ESM project. Select
matching versions of `@suites/blackbox`, `@suites/blackbox-cli` and
`@suites/blackbox-mocks` directly in the project. Add
`@suites/blackbox-capsule` for Capsule, or `@suites/blackbox-playwright`
and `@playwright/test` for Playwright. Install the selected dependencies with
the project's package manager. The commands below use pnpm.

## Bind and prepare

Start from a working Compose system in `blackbox.config.yaml`. In this example
the `checkout` system has an `api` participant. Its application must actually
use `STRIPE_URL` for the payment base URL. Declare the key under the corresponding
Compose service's `environment` with a safe, unreachable default such as
`STRIPE_URL: http://127.0.0.1:1`. Add this block **inside**
`catalog.entries.checkout`, beside `participants`.

```yaml
mocks:
  stripe:
    participant: api
    environment: STRIPE_URL
```

Run `pnpm exec blackbox catalog validate --json` and
`pnpm exec blackbox mocks install --json`. Preserve local edits if the generated
`.blackbox/mocks/runtime/` conflicts. The Sandbox starts a dedicated peer and
overrides the URL with `http://bb-mock-stripe:8080`. Stop on a missing binding,
an ignored override or any possible fallback to a real payment service. Never
supply live credentials.

For private controls give the caller just one project-scoped Compose network
with `internal: true`. The peer publishes no port and requires permission to run
a fixed Node command via Docker exec. Regular networks use host loopback.
Keep control credentials out of the app. If private control is unavailable,
do not expose a port to work around it. Use one controller, await each command
and stop the session after an uncertain write. Verify cleanup and start fresh
before trusting the journal again. A reset can affect other clients.

Save this trusted module as `.blackbox/mocks/stripe.ts`. Listing executes the
module with user permissions. Use synthetic data and a literal route.

```ts
import { httpMock } from '@suites/blackbox-mocks';

export const declined = httpMock('stripe')
  .post('/v1/payment_intents')
  .form({ amount: '2500' })
  .reply(402, { error: 'declined' });
```

Check `pnpm exec blackbox mocks list stripe --json` includes `declined`.
Each new rule replaces the active one. Unmatched traffic gets 503.

## Capsule

Run these commands from the project root in Bash with jq. Select the exact
session from `up`. Check the bound list before sending traffic. Adapt the
application request to the project's checkout contract.

```bash
set -euo pipefail
started=$(pnpm exec blackbox capsule up checkout --non-interactive --json)
sid=$(jq -er '.sessionId' <<<"$started")
stop_checkout_capsule() {
  pnpm exec blackbox capsule down "$sid" --json
}
trap stop_checkout_capsule EXIT
url=$(jq -er '.entrypoint.url' <<<"$started")
pnpm exec blackbox capsule mocks list --session "$sid" --json | jq -e '.dependencies | index("stripe") != null'
pnpm exec blackbox capsule mocks use stripe declined --session "$sid" --json
pnpm exec blackbox capsule run --session "$sid" --name "Attempt checkout" --json -- \
  curl --silent --show-error --max-time 15 --json '{"amount":2500}' "$url/checkout"
pnpm exec blackbox capsule mocks calls stripe --session "$sid" --json
pnpm exec blackbox capsule mocks reset stripe --session "$sid" --json
pnpm exec blackbox capsule down "$sid" --json
trap - EXIT
pnpm exec blackbox capsule report "$sid" --json
```

Verify cleanup is complete. Keep the JSON and HTML listed by `report`.
Their HTTP mock history retains named configurations and pre-reset calls.
Check `omittedDependencies`, `omittedEvents` and `omittedCalls` before claiming
completeness. If interrupted, confirm the exact session stopped.

## Playwright

Use `defineConfig` from `@suites/blackbox-playwright/config` with
`blackboxConfigFile: './blackbox.config.yaml'`. In `tests/checkout.spec.ts`,
request the attempt-owned `mocks` fixture. This example assumes checkout
itself returns 402. Verify the actual business response for your project.

```ts
import { expect, test } from '@suites/blackbox-playwright';
import { declined } from '../.blackbox/mocks/stripe.js';

test.system.sandbox('checkout', (suite) => {
  suite.test('rejects a declined payment', async ({ mocks, request }) => {
    await mocks.use(declined);
    const response = await request.post('/checkout', { data: { amount: 2500 } });
    expect(response.status()).toBe(402);
    const journal = await mocks.stripe.calls();
    expect(journal.total).toBe(1);
    expect(journal.calls[0]).toMatchObject({ matched: true, status: 402 });
    expect(await mocks.stripe.reset()).toEqual(journal);
  });
});
```

Run `pnpm exec playwright test tests/checkout.spec.ts`. Keep the
`blackbox-mock-interactions` attachment. For an inline rule use
`await mocks.stripe.post('/charges').json({ amount: 10 }).reply(201, { id: 'example' })`.
Reset returns the previous journal and clears the rule and calls. Check
`total`, `omitted`, method, path, status and duplicate calls. A matched
request alone does not verify application behavior.
