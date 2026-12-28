# Verify one HTTP subsystem

Use this for a trusted, isolated project with permission to build or pull images, start
Docker Compose and open a local listener. Review the Dockerfile, images, command, health
check and environment first. Avoid production credentials, endpoints and shared resources.
Keep the checkout stable during verification. The digest checks detect differences between
reads, without isolating the checkout or proving that the inventory describes the code.

1. Start from a reviewed v1 discovery inventory with no open gaps. Map one managed,
   Capsule-owned participant to one catalog subsystem, one HTTP entrypoint and one service
   in a single Compose file. Its bootstrap must be `none`. Record preexisting build inputs
   as resources. Runtime edges, other services and migrations are outside this command.
2. Match the service, readiness port and path across all three sources. Use a single
   loopback publication such as `127.0.0.1::8080` and no restart policy beyond `no`.
   For environment inputs use only a public integer `PORT` from the project or generated
   opaque authentication secrets with a `_TOKEN` or `_SECRET` suffix, such as
   `FIXTURE_CONTROL_TOKEN` bound to `${FIXTURE_CONTROL_TOKEN}`. Record the generated
   input as available to this attempt. Never put its value in the inventory or requirements.
3. Choose the expected response **before** starting. Write a separate requirements file
   like this one. Replace each placeholder with the lowercase SHA-256 of the exact file
   bytes, without a prefix. For example, run `shasum -a 256` on the inventory, root
   `blackbox.config.yaml` and selected Compose file. Review differences before updating hashes.

```json
{
  "schemaVersion": 1,
  "kind": "operational-requirements",
  "entryId": "payment-mock",
  "participantId": "bb.payment",
  "inventoryDigest": "<inventory SHA-256>",
  "catalogDigest": "<catalog SHA-256>",
  "composeDigest": "<Compose SHA-256>",
  "health": {
    "path": "/health",
    "port": 8080,
    "timeoutMs": 5000,
    "expect": { "httpStatus": 200, "json": { "status": "ready" } }
  },
  "livenessMs": 10000
}
```

4. Run from the project root with project-relative regular files. The installed Capsule
   package supplies the command and `schema/operational-requirements-v1.json`.

```sh
blackbox capsule verify --inventory .blackbox/verification/payment-mock.inventory.json --entry payment-mock --requirements .blackbox/verification/payment-mock.requirements.json --json
```

5. Check the verdict, session ID and both artifact paths. The verifier samples the owned
   container throughout a 10–60 second window and checks again after the HTTP probe.
   The final request has a 100–30000 ms deadline including the body, follows no redirects
   and requires exactly HTTP 200 and an application/json body of at most 4096 bytes with
   the single expected status field. Catalog startup has a separate readiness deadline.
   These checks cover sampled liveness and a single HTTP contract. They leave build inputs,
   dependency interactions and business behavior unverified.

Exit 0 requires `passed`, verified cleanup and retained JSON and HTML. Exit 1 means
`invalid` input or a `failed` attempt, 2 means `blocked` and 3 means `inconclusive`.
Static refusals have no session or reports. For admitted attempts inspect
`.blackbox/experiments/capsule-<sessionId>/verification.{json,html}` and the linked
Capsule report. Attempts refused during acquisition before admission may have reports
under `.blackbox/verification/attempt-*/`. Missing evidence cannot establish success.
If cleanup is uncertain, inspect the exact session and its owned Compose project before
retrying. Never tear down a different session or prune shared resources.

For a disposable negative control, change only the expected status string in a separate
copy to a known wrong value. Require `unexpected-body`, a fresh session and verified
cleanup even though startup succeeds. Preserve the original reviewed files.
