# Why this tool exists

Retries are everywhere. HTTP clients retry on timeouts. Durable workflow engines such as Temporal and Restate retry activities by default. Agent frameworks retry tool calls. Payment providers redeliver webhooks until they get a 2xx. Each retry is safe only if the server treats a repeated request as the same request.

The usual answer is an idempotency key: the client sends the same key with every attempt, and the server makes sure the work happens once. The rules for doing that well are now written down in an IETF draft, [The Idempotency-Key HTTP Header Field](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) (draft -09, November 2026): replay the result for a repeat, refuse a reused key with a different body (422), and answer 409 while the first request is still running.

Getting those rules right is hard, and getting them wrong costs money. Common bugs:
- the key is saved only after the work is done, so two parallel requests both go through;
- keys are not scoped to the caller, so one user can be sent another user's reply;
- a retry after a lost reply gets an error or a new id, although the first attempt succeeded;
- a reused key with a different body quietly returns the old result.

## The gap
API testing tools check that responses match the schema, but not what happens when a request is sent twice. [Schemathesis](https://schemathesis.readthedocs.io/en/stable/reference/checks/), the most complete open-source API fuzzer, has 15 built-in checks, and none of them covers idempotency, duplicates or concurrency (checked 27 Dec 2026). The other open-source projects in this space are server-side libraries or gateways that add idempotency, not tools that test whether an API already has it. So teams write these tests by hand, one endpoint at a time, if they write them at all.

## What idempotency-check does
You tell it which operations should be safe to retry and how to count their side effect. It then sends replays, reused keys, parallel requests, lost replies and overlapping retries, counts what really happened, and grades each operation:

| Grade | Meaning |
|---|---|
| Safe | One side effect in every case, with or without a key |
| Safe only with a key | Duplicates happen without a key, never with one |
| Allowed by the draft but risky | Something the draft permits but that can mislead a caller, such as replaying the first answer when a key is reused with a different body. A warning; `--strict` makes it a failure |
| Unsafe | Duplicates or a wrong answer even with a key |
| Not testable | The case could not run, with the reason shown |

It counts side effects through a hook you write (a count URL or a function), never from the API's own replies. A server that charges twice can still send a tidy replay.

Webhook handlers get their own checks (duplicate, out-of-order and badly signed deliveries). An adapter that runs the same checks against AI payment tools over MCP is planned ([decision 001](decisions/001-v0.1-scope.md)).
