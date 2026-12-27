# idempotency-check

[![Tests](https://github.com/haziqasjad/idempotency-check/actions/workflows/ci.yml/badge.svg)](https://github.com/haziqasjad/idempotency-check/actions/workflows/ci.yml)

**Checks that a retried, duplicated or parallel request to your API causes exactly one side effect.**

Clients retry, networks drop replies, users double-click and webhooks arrive twice. idempotency-check sends those situations to your API on purpose, counts what really happened, and tells you which operations are safe to retry. It reads OpenAPI and runs as a CLI, a Playwright fixture and a GitHub Action. It needs no AI model and no paid service.

## See it in 30 seconds

```sh
git clone https://github.com/haziqasjad/idempotency-check && cd idempotency-check
npm ci
npm run demo
```

The demo runs every API check against a small payments server, once as written and once with each of three planted bugs. Each bug is caught by the checks meant to catch it:

![The demo's summary: checks C1 to C7 down the side, four servers across. The safe server is Safe on every check. "new-key" (charges again on every retry) is UNSAFE on C1 to C5 and needs a key on C6. "no-lock" (parallel requests race through) is UNSAFE on C3 and C5. "no-scope" (keys shared between users) is UNSAFE on C7.](docs/demo.svg)

```
               safe        new-key     no-lock     no-scope
C1 replay      Safe        UNSAFE      Safe        Safe
C2 new body    Safe        UNSAFE      Safe        Safe
C3 parallel    Safe        UNSAFE      UNSAFE      Safe
C4 lost reply  Safe        UNSAFE      Safe        Safe
C5 overlap     Safe        UNSAFE      UNSAFE      Safe
C6 no key      Safe        Key needed  Safe        Safe
C7 two users   Safe        Safe        Safe        UNSAFE
```

Each grade comes with its reason, for example `5 requests at once made 5 side effects`. See the full [sample report](docs/sample-report.md), which is the Markdown report the GitHub Action writes to a job summary. `npm run demo -- --webhooks` adds the webhook checks.

## What it catches

| Bug | Checks |
|---|---|
| A retry charges the customer again | C1 replay, C4 lost reply |
| Parallel or overlapping requests race past the duplicate check | C3 parallel, C5 overlap |
| One user is sent another user's reply for the same key | C7 two users |
| A reused key with a different body is quietly accepted | C2 new body |
| Keys are optional, so requests without one make duplicates | C6 no key |
| A key never expires, or expires too early (opt-in) | C8 expiry |
| A webhook is processed twice, out of order or unsigned | W1-W4 |

Expected status codes follow the IETF draft [draft-ietf-httpapi-idempotency-key-header-09](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/): 400 for a missing key, 422 for a key reused with a different body, 409 while a request is still in progress.

<details>
<summary>All checks and when they pass</summary>

| # | Check | Passes when |
|---|---|---|
| C1 | Same key, same body, sent twice | The second reply matches the first; one side effect |
| C2 | Key reused with a different body | Refused (422); no extra side effect. A replay of the first answer is a warning, "Allowed by the draft but risky" (a failure with `--strict`) |
| C3 | N parallel requests with one key | One side effect; the others get a replay or 409 |
| C4 | Reply lost after the server ran it; client retries | One side effect; the retry's answer matches |
| C5 | Slow first request; a retry overlaps it | 409 with Retry-After (or a wait); never a false "failed" |
| C6 | No key sent | Reported as "key required" or "duplicates allowed" |
| C7 | Same key from two users | Two separate results; no cross-user leak |
| C8 | Key expiry (opt-in) | The key can be reused after its time-to-live, not before |
| W1 | Same event delivered twice | One side effect |
| W2 | Events out of order (for example "refunded" before "succeeded") | Final state is right, or the handler asks for a retry and gets it right then |
| W3 | Bad or missing signature (none, wrong secret, body changed, old timestamp) | Refused, no side effect |
| W4 | Delivery retried after the sender timed out | One side effect |

</details>

## Grades

| Grade | Meaning |
|---|---|
| Safe | One side effect in every case, with or without a key |
| Safe only with a key | Duplicates happen without a key, never with one |
| Allowed by the draft but risky | Something the IETF draft permits but that can mislead a caller (a warning; `--strict` fails it) |
| Unsafe | Duplicates or a wrong answer even with a key |
| Not testable | The case could not run; the reason is always shown |

## How it decides

- **Your counter is the judge, never the API's replies.** A server that charges twice can still send a tidy replay, so you give it a way to count the side effect: a URL or a function. An optional second counter (for example a database query) cross-checks it.
- **Every case is tagged with its own run id**, so counts never mix between cases.
- **Lost and slow replies are real.** A local fault proxy lets your server finish, then drops the reply or holds it while a retry overlaps.

## Use it on your API

Write a config that says how to call the operation and how to count its side effect:

```ts
// idem.config.ts
import type { Config } from "idempotency-check";

const config: Config = {
  baseUrl: "http://localhost:3000",
  users: { alice: { headers: { Authorization: "Bearer test-token" } } },
  // The oracle: a URL that returns how many side effects carry this run id.
  counter: { url: "http://localhost:3000/admin/payments?reference={runId}", path: "count" },
  operations: [
    {
      id: "createPayment", // an operationId from your spec, or give method and path
      body: { amount: 500, currency: "usd", reference: "{runId}" },
      // key: { in: "body", path: "payment_id" },   // when the key is a body field
      // changingFields: ["meta.request_id"],        // allowed to differ on a replay
    },
  ],
};
export default config;
```

```sh
npx idempotency-check check --spec openapi.yaml          # finds idempotency.config.{ts,mjs,js,json}
npx idempotency-check check -c idem.config.ts --junit reports/junit.xml --json reports/report.json --markdown summary.md
npx idempotency-check check --checks C8                  # key expiry: opt-in, needs keyTtlMs
npx idempotency-check list --spec openapi.yaml           # operations worth checking
npx idempotency-check checks                             # what each check does
```

C7 needs two entries in `users`. C6 reports "key required", "deduplicated" or "duplicates allowed"; set `requireKey: true` on an operation to make "duplicates allowed" fail. C8 waits for the key's stated time-to-live (`keyTtlMs`), so it runs only when named.

Reports: the console report always prints; `--json`, `--junit` and `--markdown` write the others. In JUnit, Unsafe is a failure, Not testable is skipped, and "Allowed by the draft but risky" passes with a warning property. The config is checked before anything runs, and every problem is listed in plain words.

C4 and C5 run the first request through a local fault proxy. It lets your server finish, then drops the reply (C4) or holds it while a retry overlaps (C5). Tune them per operation with `parallel` (C3, default 5), `holdMs` (C5, default 300) and `overlapDelayMs` (C5, default 20).

The counter can also be a function, `count: async ({ runId }) => number`, which can query your database. The exit code is 1 when any grade is Unsafe. "Allowed by the draft but risky" is a warning; add `--strict` to make it fail the run.

## Setup per case

When the call under test sits inside a resource that each case must create first (for example a cart and its token), add a `setup` hook. It runs before each case, once per user, and its values fill `{name}` placeholders in the path, headers, body and counter:

```ts
setup: { method: "POST", path: "/carts", body: {}, extract: { cartId: "id", cartToken: "token" } },
operations: [{
  id: "addPayment",
  method: "POST",
  path: "/carts/{cartId}/payments",
  headers: { "X-Cart-Token": "{cartToken}" },
  body: { amount: 500, currency: "usd" },
}],
counter: { url: "http://localhost:3000/admin/payments?cart={cartId}" },
```

Add `crossCheck` (a second counter, for example a database query) to count every case twice. Grades come from `counter`, and any disagreement leads the reason ([decision 010](docs/decisions/010-cross-check-counter.md)).

For a worked example on a real open-source shop, see [checking a local Spree 6 store](docs/targets/spree.md) as a signed-in customer, with its database as the cross-check.

`setup` can also be a function, `async ({ runId, user, userHeaders, send }) => ({ cartId, cartToken })`, for longer flows. If setup fails, the case is graded Not testable with the reason. See [decision 009](docs/decisions/009-setup-hook.md).

## Webhooks

Add `webhooks` to the config (a config may have operations, webhooks or both):

```ts
webhooks: [{
  id: "stripeWebhook",
  url: "/webhooks",                        // or a full URL
  secret: process.env.WEBHOOK_TEST_SECRET!, // a test secret
  // signer: "stripe" (default: Stripe-Signature, t= and v1= HMAC-SHA256), or your own:
  // signer: ({ payload, secret, timestamp }) => ({ "X-Signature": hmac(secret, payload) }),
  event: { id: "{eventId}", type: "payment_intent.succeeded", data: { object: { metadata: { reference: "{runId}" } } } },
  outOfOrder: { events: [succeeded, refunded], state: { url: ".../orders?ref={runId}", path: "state" }, expected: "refunded" },
}],
```

Each delivery gets a fresh `{eventId}`, except W1 and W4, which deliver the same event again with a new signature. W3 first checks that a correctly signed event is accepted, so a wrong secret shows as Not testable instead of a pass. With the Stripe signer, or `toleranceSec` set, W3 also sends a correctly signed event with an old timestamp. See `examples/webhooks.config.ts`.

## Playwright fixture

`@playwright/test` is an optional peer dependency. Requests go through Playwright's `request` context, so they appear in traces.

```ts
import { test } from "idempotency-check/playwright";

test.use({ idempotencyConfig: "idempotency.config.ts" }); // or a Config object

test("payments are retry-safe", async ({ idem }) => {
  await idem.check("createPayment", { checks: ["C1", "C3", "C4"] }); // fails the test on any Unsafe grade
});

test("grades without failing", async ({ idem }) => {
  const report = await idem.run("createPayment");
  // report.rows: one grade per check
});
```

Both attach the Markdown and JSON reports to the test. An operation can also be passed inline: `idem.check({ id, method, path, body })`.

## GitHub Action

```yaml
- uses: haziqasjad/idempotency-check/action@main # pin to a release tag or commit once released
  with:
    config: idempotency.config.ts
    spec: openapi.yaml
    # checks: C1,C2,C3
    # strict: "true"
    # test-reporter: "true"   # opt-in: show JUnit results with dorny/test-reporter (pinned to a commit SHA)
```

By default the Action writes the Markdown report to the job summary and uploads JSON, JUnit and Markdown as an artifact. It fails the step on any Unsafe grade (`fail-on-unsafe: "false"` to only report). Outputs: `exit-code` and `report-json`. Every action it uses is pinned to a full commit SHA. See [decision 008](docs/decisions/008-action-reports-and-pinning.md).

## Reference server

`reference-server/` is a small payments API with one safe variant and several unsafe ones, each with a single planted bug. `reference-server/webhook-handler.ts` does the same for a webhook handler. The checker's own tests run every check against them.

```sh
npm run reference-server -- --variant unsafe-no-lock --latency 200
npm run reference-server -- --variant safe --carts      # Spree-like cart mode, for the setup hook
npm run webhook-handler -- --variant unsafe-late-dedupe --latency 200
```

## Status

Early development (pre-0.1): not published to npm yet. Design choices are recorded in [docs/decisions/](docs/decisions/), and [docs/why.md](docs/why.md) explains why the tool exists. An adapter for AI payment tools (MCP) is planned.

## Development

Requires Node 22 or later.

```sh
npm install
npm run demo             # the 30-second demo
npm test                 # unit tests and the self-test
npm run test:playwright  # the Playwright fixture
npm run test:repeat      # timing checks, 20 runs per variant
npm run typecheck
```

## Licence

MIT
