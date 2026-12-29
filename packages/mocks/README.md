# HTTP mocks

Select `@suites/blackbox-mocks` as a direct dependency alongside the Blackbox CLI,
using matching package versions. Use Node 22.22.2 or later and Docker. In the
trusted project root, install the agent instructions and Docker build context.

```sh
pnpm exec blackbox skills install mocks --codex --yes
pnpm exec blackbox mocks install --json
```

The first command installs `.agents/skills/mocks/SKILL.md`. The second creates
`.blackbox/mocks/runtime/`, leaves identical files unchanged and refuses a
conflict. Keep this generated directory separate from authored definitions.
To upgrade, inspect and move the old context aside before installing again.
Mockttp is pinned in the standalone container lock and installed by Docker
during build. Host tests do not need the engine in their dependency graph.

## Write one trusted module per dependency

Save this as `.blackbox/mocks/stripe.ts` in an ESM project.

```ts
import { httpMock } from '@suites/blackbox-mocks';

const stripe = httpMock('stripe');
export const declined = stripe
  .post('/v1/payment_intents')
  .form({ amount: '2500', currency: 'usd' })
  .reply(402, { error: 'declined' }, { 'x-reason': 'limit' });
```

`pnpm exec blackbox mocks list stripe --json` loads the module and reports its
named exports. Use only reviewed code and erasable TypeScript. The CLI loader
runs trusted project code in a child with an empty environment, a five-second
timeout and a 256 KiB output limit. It has the user's filesystem and network
permissions. Direct imports run in the importing test process. Both paths
validate plain data before sending it to the local control port.

## Configure and observe

Given a session-owned `mocks` handle and the imported `declined` definition,
apply one response before exercising the application. The application must
already point at the mock's internal service URL.

```ts
await mocks.use(declined);
// Exercise the application. Check the actual application outcome separately.
const journal = await mocks.stripe.calls();
const finalJournal = await mocks.stripe.reset();

// Inline configuration also replaces the single active rule.
await mocks.stripe.post('/charges').json({ amount: 10 }).reply(201, { id: 'example' });
```

- Use GET, POST, PUT, PATCH or DELETE with a literal path. Query parameters
  are ignored. JSON matching is exact. URL-encoded form matching accepts
  additional fields. Omit the matcher for any body. GET /health is reserved.
- A definition is at most 16 KiB. Replies are JSON with a fixed 2xx, 4xx or
  5xx status (except 204 and 205) and optional safe headers. Unmatched HTTP
  requests receive 503. No rule forwards traffic.
- Replacing a rule retains the journal. Reset returns its previous contents,
  removes the rule and clears the counter. A request that finishes after reset
  goes into the next journal, even if it matched the previous rule.
  The last 64 receipts include sequence, method, matched rule path or
  `[unmatched]`, status and match flag.
  Check `total` and `omitted` before asserting complete history.

## Control access and isolation

Capsule and Playwright select the first project-scoped network the application
uses in the normalized Compose model. To keep a peer private, give its caller
one eligible network and set `internal: true` on that network. Keep all runtime
dependencies reachable there. A separate application entrypoint still needs
its own reachable route. This setting alone cannot prevent another service or
a second network from forwarding traffic.

- On an internal network the mock publishes **no host port**. Blackbox uses
  `docker exec -i` with a fixed Node program in the exact mock container.
  The program checks the dependency name and session credential before using
  the authenticated control API on container loopback. Only calls, use and
  reset are available. Require a trusted Docker CLI, context, daemon and
  runtime image. Do not mount a Docker socket or grant the app Docker access.
- On a regular network Blackbox publishes the control port only on an ephemeral
  `127.0.0.1` port. In both cases the application uses the same internal data
  URL on port 8080. Control traffic never goes through the application.
- Host mode, external-only networks and fixed shared network names cannot
  supply the required project-scoped network. A missing, duplicate or
  mismatched private peer blocks control. There is no host-port fallback.

Serialize control commands per dependency. A private write blocks competing
commands and invalidates earlier reads still in flight. If use or reset
loses its acknowledgement, stop the session and verify cleanup before
starting another. Treat that journal as incomplete. Cancellation cannot undo
a write already accepted by the peer. This guard belongs to one control
instance. It cannot coordinate independent clients or protect against a
reset issued elsewhere.

## Managing your own peer

- Use one container per dependency per sandbox. Set `BLACKBOX_MOCK_NAME` and
  a unique random `BLACKBOX_MOCK_TOKEN` of 32–128 hexadecimal characters.
  Keep data port 8080 inside the sandbox and publish control port 9090 on
  127.0.0.1 with an ephemeral host port. Keep the token out of application
  containers and artifacts. A host owner can construct `createMocks` with
  a map from dependency name to `{ origin, token }`, then call `dispose()`
  before removing its containers. Disposal cancels client calls only.

Maintainers can run `pnpm build` followed by
`node --test scripts/mocks/runtime.test.mjs` to exercise installation,
matching, rejection, isolation and removal of two disposable Docker peers.
