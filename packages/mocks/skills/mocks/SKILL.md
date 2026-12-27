---
name: mocks
description: Define trusted HTTP mock responses and check isolated outbound calls in Blackbox.
---

# Exercise an outbound HTTP dependency

1. Confirm the project selects `@suites/blackbox-mocks`. Run
   `blackbox mocks install --json` from the trusted project root. Preserve
   local edits if the generated Docker context conflicts.
2. Create one reviewed `.blackbox/mocks/<dependency>.ts` file. Use named
   exports, synthetic data and the literal request path. Listing executes
   the module with local user permissions. Never load untrusted code.
3. For example, write `.blackbox/mocks/stripe.ts` as follows.

```ts
import { httpMock } from '@suites/blackbox-mocks';

export const declined = httpMock('stripe')
  .post('/v1/payment_intents')
  .form({ amount: '2500' })
  .reply(402, { error: 'declined' });
```

4. Verify `blackbox mocks list stripe --json` includes `declined`. Confirm
   the sandbox owns a dedicated peer and the application's endpoint override
   points to that peer on port 8080. Keep control port 9090 on loopback.
   Stop if the target could be a real external service.
5. With the session's typed handle, import the named export and call
   `await mocks.use(declined)`. For an inline exact JSON rule use
   `await mocks.stripe.post('/charges').json({ amount: 10 }).reply(201, { id: 'example' })`.
   Each replaces the active rule. Unmatched traffic gets 503.
6. Exercise the application once. Verify its observable response and inspect
   `await mocks.stripe.calls()` for method, path, status, match and duplicate
   calls. Record `omitted` counts and missing evidence explicitly. Receipts
   establish delivery to the local peer only.
7. Save the journal returned by `await mocks.stripe.reset()` before teardown.
   Reset also removes the rule. Release the sandbox through its owner.
   Never copy tokens, live credentials or customer data into evidence.
