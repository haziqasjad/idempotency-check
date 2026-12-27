# Usage guide

Everything the [README](../README.md) leaves out: the config, the counter, CLI flags, reports, tuning, per-case setup, the cross-check counter, webhooks, the Playwright fixture and the GitHub Action.

> **It makes real requests that create real records.** Run it against a local, test or staging environment, never production.

## Install

Until the first npm release, install from GitHub. npm builds the package on install. Add `#<commit>` to pin a commit.

```sh
npm i -D github:haziqasjad/idempotency-check
```

Requires Node 22.18 or later, which loads `.ts` config files with its built-in type stripping. Only erasable TypeScript works in a config (no `enum` or `namespace`). On older Node 22, use a `.mjs` or `.json` config.

## Config

The CLI looks for `idempotency.config.ts`, `.mjs`, `.js` or `.json` in the working directory, or takes `-c <file>`. The config is checked before anything runs, and every problem is listed in plain words.

```ts
import type { Config } from "idempotency-check";

const config: Config = {
  baseUrl: "http://localhost:3000",
  users: {
    alice: { headers: { Authorization: "Bearer a" } },
    bob: { headers: { Authorization: "Bearer b" } },
  },
  counter: { url: "http://localhost:3000/admin/payments?ref={runId}" },
  operations: [
    {
      id: "createPayment", // an operationId from your spec, or give method and path
      method: "POST",
      path: "/payments",
      body: { amount: 500, currency: "usd", reference: "{runId}" },
      // key: { in: "header", name: "X-Idempotency-Key" },
      // key: { in: "body", path: "payment_id" },
      // changingFields: ["meta.request_id"],  // allowed to differ on a replay
      // requireKey: true,                     // C6: "duplicates allowed" fails
      // keyTtlMs: 86_400_000,                 // C8: the key's stated time-to-live
    },
  ],
};
export default config;
```

- **`{runId}`** is replaced in every case with a fresh id, wherever it appears in the body, headers or path. It must end up somewhere your counter can count, such as a stored reference field.
- **The key** goes in the `Idempotency-Key` header by default. Use `key` for another header name or a body field.
- **Users:** each user's headers go on every request. The first user is used unless a check needs two. C7 needs two; with one, C7 is Not testable.
- **`method` and `path`** can come from an OpenAPI file: pass `--spec openapi.yaml` and use the `operationId` as `id`.

## The counter

The counter tells the tool how many side effects a case caused. It is the judge, so the API's own replies never grade themselves.

**A URL.** The tool sends `GET` to it, with `{runId}` filled in and the `headers` you give. It must answer 2xx with JSON holding a number at `path` (default `count`), for example `{ "count": 1 }`. A non-2xx reply or a missing number is an error, and the case is Not testable.

```ts
counter: {
  url: "http://localhost:3000/admin/payments?ref={runId}",
  path: "count",
  headers: { Authorization: "Bearer admin" },
},
```

**A function,** when you can query the database but have no count endpoint:

```ts
counter: {
  count: async ({ runId }) =>
    Number((await db.query("select count(*) from payments where reference = $1", [runId])).rows[0].count),
},
```

The function must return a number. Database drivers often return counts as strings, hence `Number(...)`.

The count is read twice, 250 ms apart (`settleMs`), so late writes are seen.

**A misconfigured counter does not fail the run.** If the counter cannot be read, every case is Not testable, and Not testable alone exits 0. Check the report, or fail the job when nothing was graded (see [GitHub Action](#github-action)).

**Duplicate types.** Reasons name what was duplicated:

| Code | Meaning |
|---|---|
| D1 | Money taken twice |
| D2 | Two holds |
| D3 | Extra records, no extra money |
| D4 | Repeat success events |
| D5 | A different answer on retry |

"xN" says how many times it was seen; for D1-D4 that is the number of extra side effects beyond the one intended. Set `effect` on an operation to say what an extra side effect is: `"charge"` (D1, the default), `"hold"` (D2) or `"record"` (D3).

**Cross-check counter.** Add `crossCheck` (a second counter in the same form) to count every case twice. Grades come from `counter`, and any disagreement leads the reason ([decision 010](decisions/010-cross-check-counter.md)).

## CLI

```sh
npx idempotency-check check                # finds idempotency.config.*
npx idempotency-check check -c config/idem.ts --spec openapi.yaml
npx idempotency-check check --checks C1,C3 --operation createPayment
npx idempotency-check check --checks C8    # key expiry: opt-in
npx idempotency-check check --strict       # the draft warning fails too
npx idempotency-check check -v             # every request of every case
npx idempotency-check list --spec openapi.yaml   # operations worth checking
npx idempotency-check checks               # what each check does
```

Default checks: C1-C7 for operations and W1-W4 for webhooks. C8 waits for the key's time-to-live, so it runs only when named.

**Exit codes:** 0 no Unsafe grade, 1 at least one Unsafe grade, 2 config or usage error. Not testable alone exits 0. "Allowed by the draft but risky" is a warning and exits 0 unless `--strict`.

## Reports

The console report always prints.

```sh
npx idempotency-check check \
  --json reports/report.json \
  --junit reports/junit.xml \
  --markdown reports/summary.md
```

In JUnit, Unsafe is a failure, Not testable is skipped, and "Allowed by the draft but risky" passes with a warning property. See the [sample report](sample-report.md) for the Markdown format.

## Tuning

| Setting | Check | Default | Meaning |
|---|---|---|---|
| `parallel` | C3 | 5 | Requests sent at once |
| `holdMs` | C5 | 300 | How long the proxy holds the first reply |
| `overlapDelayMs` | C5 | 20 | When the retry is sent |
| `settleMs` | all | 250 | Wait between the two counter reads |
| `timeoutMs` | all | 10000 | Per-request timeout |

`parallel`, `holdMs` and `overlapDelayMs` are set per operation; `settleMs` and `timeoutMs` for the whole config. C4 and C5 run the first request through a local fault proxy, which lets your server finish, then drops the reply (C4) or holds it while a retry overlaps (C5).

## Setup per case

When the call under test sits inside a resource that each case must create first (for example a cart and its token), add `setup`. It runs before each case, once per user, and its values fill `{name}` placeholders in the path, headers, body and counter.

```ts
setup: {
  method: "POST",
  path: "/carts",
  body: {},
  extract: { cartId: "id", cartToken: "token" },
},
operations: [{
  id: "addPayment",
  method: "POST",
  path: "/carts/{cartId}/payments",
  headers: { "X-Cart-Token": "{cartToken}" },
  body: { amount: 500, currency: "usd" },
}],
counter: { url: "http://localhost:3000/admin/payments?cart={cartId}" },
```

`setup` can also be a function, `async ({ runId, user, userHeaders, send }) => ({ cartId, cartToken })`, for longer flows. If setup fails, the case is Not testable with the reason ([decision 009](decisions/009-setup-hook.md)).

## Webhooks

Add `webhooks` to the config. A config may have operations, webhooks or both.

```ts
webhooks: [{
  id: "stripeWebhook",
  url: "/webhooks",                          // or a full URL
  secret: process.env.WEBHOOK_TEST_SECRET!,  // a test secret
  event: {
    id: "{eventId}",
    type: "payment_intent.succeeded",
    data: { object: { metadata: { reference: "{runId}" } } },
  },
  outOfOrder: {
    events: [succeeded, refunded],
    state: { url: ".../orders?ref={runId}", path: "state" },
    expected: "refunded",
  },
}],
```

- **Signing:** `signer: "stripe"` is the default (`Stripe-Signature` with `t=` and `v1=` HMAC-SHA256). For any other provider, pass a function: `signer: ({ payload, secret, timestamp }) => ({ "X-Signature": ... })`.
- **Event ids:** each delivery gets a fresh `{eventId}`, except W1 and W4, which deliver the same event again with a new signature.
- **W3** first checks that a correctly signed event is accepted, so a wrong secret shows as Not testable, not as Safe. With the Stripe signer, or `toleranceSec` set, it also sends a correctly signed event with an old timestamp.
- **W4** waits `deliveryTimeoutMs` (default 500) before retrying.

See [`examples/webhooks.config.ts`](../examples/webhooks.config.ts).

## Playwright fixture

`@playwright/test` is an optional peer dependency.

```ts
import { test } from "idempotency-check/playwright";

test.use({ idempotencyConfig: "idempotency.config.ts" }); // or a Config object

test("payments are retry-safe", async ({ idem }) => {
  await idem.check("createPayment", { checks: ["C1", "C3", "C4"] }); // fails on any Unsafe grade
});

test("grades without failing", async ({ idem }) => {
  const report = await idem.run("createPayment");
});
```

Both attach the Markdown and JSON reports to the test. An operation can also be passed inline: `idem.check({ id, method, path, body })`.

## GitHub Action

The API under test, and its counter, must be running and reachable earlier in the same job.

```yaml
jobs:
  idempotency:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm start &
      - run: npx wait-on http://localhost:3000/health
      - uses: haziqasjad/idempotency-check/action@main
        with:
          spec: openapi.yaml   # config: idempotency.config.* by default
```

| Input | Default | Meaning |
|---|---|---|
| `config` | `idempotency.config.*` | Config file |
| `spec` | none | OpenAPI file |
| `checks` | C1-C7, plus W1-W4 for webhooks | Comma-separated checks |
| `operations` | all | Comma-separated operation ids |
| `strict` | `"false"` | Treat the draft warning as Unsafe |
| `working-directory` | `.` | Where the config and spec live |
| `fail-on-unsafe` | `"true"` | Fail the step on any Unsafe grade |
| `test-reporter` | `"false"` | Opt-in: show JUnit results with dorny/test-reporter |
| `job-summary`, `upload-artifact` | `"true"` | Write the job summary; upload the reports |

Outputs: `exit-code` and `report-json`. To fail the job when nothing could be graded (for example a misconfigured counter), add a step after it:

```yaml
- uses: haziqasjad/idempotency-check/action@main
  id: idem
- env:
    REPORT: ${{ steps.idem.outputs.report-json }}
  run: |
    node -e '
      const r = require(process.argv[1]);
      if (!r.rows.some((x) => x.grade !== "Not testable")) {
        console.error("nothing was graded"); process.exit(1);
      }' "$REPORT"
```

 The step always fails on exit code 2 (config or setup error). The Action builds the checker from its own source, so it works before the npm release. Every action it uses is pinned to a full commit SHA ([decision 008](decisions/008-action-reports-and-pinning.md)). Once there is a release, pin `@main` to a tag or commit.

## Reference server

`reference-server/` is a small payments API with one safe variant and several unsafe ones, each with a single planted bug. `reference-server/webhook-handler.ts` does the same for a webhook handler. The checker's own tests run every check against them.

```sh
npm run reference-server -- --variant unsafe-no-lock --latency 200
npm run reference-server -- --variant safe --carts      # cart mode, for the setup hook
npm run webhook-handler -- --variant unsafe-late-dedupe --latency 200
```
