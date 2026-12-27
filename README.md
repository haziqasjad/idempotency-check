# idempotency-check

[![Tests](https://github.com/haziqasjad/idempotency-check/actions/workflows/ci.yml/badge.svg)](https://github.com/haziqasjad/idempotency-check/actions/workflows/ci.yml)

**Find out whether your API is safe to retry: one charge, one order, one email, however often a request is repeated.**

Clients retry, networks drop replies, users double-click and webhooks arrive twice. idempotency-check sends those situations to your API on purpose, counts what really happened, and grades each operation. It reads OpenAPI and runs as a CLI, a Playwright fixture and a GitHub Action, on your machine or in CI, with no external service or account.

> **Status: pre-0.1.** Not on npm yet: install it from GitHub, as below.

## See it in 30 seconds

```sh
git clone https://github.com/haziqasjad/idempotency-check
cd idempotency-check
npm ci
npm run demo
```

The demo checks a small payments server four times: as written, and with each of three planted bugs (deliberate defects). It prints a report for each, then this summary:

![Summary grid printed by npm run demo. Rows are checks C1 to C7, columns are four servers. The safe server is Safe on every check. new-key is UNSAFE on C1 to C5 and shows Key needed on C6. no-lock is UNSAFE on C3 and C5. no-scope is UNSAFE on C7.](docs/demo.svg)

- **safe**: Safe on all seven checks.
- **new-key** (charges again on every retry): Unsafe on C1-C5.
- **no-lock** (parallel requests race through): Unsafe on C3 and C5.
- **no-scope** (keys shared between users): Unsafe on C7, a cross-user leak.

"Key needed" means Safe only with a key: duplicates happen without one. Each grade comes with its reason, for example "5 requests at once made 5 side effects". See the full [sample report](docs/sample-report.md), the format the GitHub Action writes to a job summary. To include the webhook checks:

```sh
npm run demo -- --webhooks
```

## What it catches

- **C1, C4:** a retry charges again, including after a lost reply.
- **C2:** a reused key with a different body is quietly accepted.
- **C3, C5:** parallel or overlapping requests race past the duplicate check.
- **C6:** keys are optional, so requests without one make duplicates.
- **C7:** one user is sent another user's reply for the same key.
- **C8 (opt-in):** a key never expires, or expires too early.
- **W1-W4:** a webhook is processed twice, out of order, or unsigned.

<details>
<summary>Each check and when it passes</summary>

| # | Passes when |
|---|---|
| C1 | Same key and body twice: the second reply matches the first; one side effect |
| C2 | Same key, different body: refused (422); no extra side effect. A replay of the first answer is the warning "Allowed by the draft but risky" |
| C3 | 5 parallel requests with one key: one side effect; the others get a replay or 409 |
| C4 | Reply dropped after the server ran it, then a retry: one side effect; the retry gets the answer the lost reply had |
| C5 | A retry while the first reply is still on its way: 409 (ideally with Retry-After) or the same answer, and one side effect. Fails if the retry gets an error although the first request succeeded |
| C6 | No key: reported as "key required", "deduplicated" or "duplicates allowed" |
| C7 | Same key from two users: two separate results; neither sees the other's reply |
| C8 | The key can be reused after its stated time-to-live, and not before |
| W1 | Same event delivered twice: one side effect |
| W2 | Events in reverse order: the final state is right, or the handler asks for a retry and gets it right then |
| W3 | No signature, wrong secret, changed body or old timestamp: refused, no side effect |
| W4 | Redelivered after the sender timed out: one side effect |

</details>

## How the checker itself is tested

- **Planted bugs.** Every check must pass the safe server and flag the variant built to break it. The API server has 5 planted bugs (the demo shows three) plus a key-optional variant; the webhook handler has 5. C8 is tested with wrong stated key lifetimes instead.
- **Cited expectations.** Expected status codes come from the IETF draft [draft-ietf-httpapi-idempotency-key-header-09](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/): 400 missing key, 422 key reused with a different body, 409 still in progress.
- **No flaky timing.** CI runs the timing checks 20 times per variant and fails on a single different grade.
- **The demo is enforced.** CI fails if the demo stops matching the summary grid in "See it in 30 seconds". It also runs this repo's own GitHub Action and checks its grades and exit codes.

Details: [docs/test-strategy.md](docs/test-strategy.md).

## Grades

| Grade | Meaning |
|---|---|
| Safe | One side effect in every case, with or without a key |
| Safe only with a key | Duplicates without a key, never with one ("Key needed" in the demo summary) |
| Allowed by the draft but risky | The IETF draft permits it, but it can mislead a caller. A warning; `--strict` makes it a failure |
| Unsafe | Duplicates or a wrong answer even with a key |
| Not testable | The case could not run; the reason is always shown |

Each reason says what was duplicated, for example "money taken twice". The [usage guide](docs/usage.md#the-counter) lists these duplicate types (D1-D5).

## How it decides

- **Your counter is the judge, never the API's replies.** A server that charges twice can still send a tidy replay, so you tell the tool how to count the side effect (see [decision 003](docs/decisions/003-counting-side-effects.md)). An optional second counter, such as a database query, cross-checks the first ([decision 010](docs/decisions/010-cross-check-counter.md)).
- **Every case gets its own run id**, so counts never mix between cases.
- **Lost and slow replies are real.** A local fault proxy lets your server finish, then drops the reply or holds it while a retry overlaps.
- **A wrong setup is not a pass.** If a case cannot run, it is Not testable. For example, W3 first checks that a correctly signed event is accepted, so a wrong secret never shows as Safe.

## What a Safe grade does not promise

- It means no duplicate was seen in these scenarios, with these timings. It does not prove the API is race-free under every load, instance count or failover.
- It is only as good as your counter; use the cross-check counter if you can.
- The timing checks use defaults you can tune (see the [usage guide](docs/usage.md)).

> **It makes real requests that create real records.** Run it against a local, test or staging environment, never production.

## Try it on your API

Until the first npm release, install it from GitHub (Node 22.18 or later):

```sh
npm i -D github:haziqasjad/idempotency-check
npx idempotency-check check
```

A config says how to call the operation and how to count its side effect:

```ts
// idempotency.config.ts
import type { Config } from
  "idempotency-check";

const api = "http://localhost:3000";

const config: Config = {
  baseUrl: api,
  users: {
    alice: {
      headers: {
        Authorization: "Bearer a",
      },
    },
    bob: {
      headers: {
        Authorization: "Bearer b",
      },
    },
  },
  // GET this URL ({runId} filled in);
  // it must return { "count": 1 }.
  counter: {
    url: `${api}/count?ref={runId}`,
  },
  operations: [
    {
      id: "createPayment",
      method: "POST",
      path: "/payments",
      body: {
        amount: 500,
        currency: "usd",
        reference: "{runId}",
      },
    },
  ],
};
export default config;
```

- **`{runId}`** must reach something your counter can count, such as a stored reference field.
- **The key** goes in the `Idempotency-Key` header by default. Use `key` for another header or a body field.
- **Two users** let C7 run; with one, C7 is Not testable.
- **No count endpoint?** The counter can be a function that queries your database.

Exit codes: 0 no Unsafe grade, 1 at least one Unsafe, 2 config error or nothing graded. If every case is Not testable (usually a misconfigured counter), the run fails with exit code 2 ([decision 011](docs/decisions/011-nothing-graded-fails.md)). Some Not testable cases alongside graded ones still pass.

The [usage guide](docs/usage.md) covers the rest: every CLI flag, reports (JSON, JUnit, Markdown), tuning, per-case setup, the cross-check counter, webhooks, the Playwright fixture and the GitHub Action.

### Playwright fixture

```ts
import { test } from
  "idempotency-check/playwright";

test("safe", async ({ idem }) => {
  // Fails on any Unsafe grade.
  await idem.check("createPayment");
});
```

It reads `idempotency.config.ts` by default. Requests go through Playwright's `request`, so they show in traces.

### GitHub Action

```yaml
# Start your API and wait for it.
- run: npm start &
- run: npx wait-on tcp:3000
# @main to try it; pin a commit SHA in CI.
- uses: haziqasjad/idempotency-check/action@main
```

It writes the report to the job summary and uploads JSON, JUnit and Markdown. It fails the step on an Unsafe grade or a config error; set `fail-on-unsafe` to `"false"` to only report. The Action builds from source, so it works before the npm release.

## Worked example

[Checking a local Spree 6 store](docs/targets/spree.md): a real open-source shop, checked as a signed-in customer, with its database as the cross-check counter.

## Design

Design choices are recorded in [docs/decisions/](docs/decisions/); [docs/why.md](docs/why.md) explains why the tool exists.

## Development

Requires Node 22.18 or later.

```sh
npm ci
npm run demo
npm test
npm run test:playwright
npm run typecheck
# timing checks, 20 runs per variant:
npm run test:repeat
```

## Licence

MIT
