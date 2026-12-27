# How the checker itself is tested

- **Planted bugs are the main test.** The reference server (`reference-server/`) has a safe variant and one unsafe variant per planted bug. Each check must turn red on the variant with its bug and green on the safe one. This is the checker's own mutation test.
- **The reference server is tested first.** `test/reference-server.test.ts` proves each variant behaves as designed: safe follows the rules, and each unsafe variant breaks only its own rule. Each test cites the draft section or Spree doc it relies on.
- **Unit tests** cover grading, reply comparison, counting and report output, using recorded observations and no network.
- **Repeat runs** for the timing checks (C3, C4, C5): `npm run test:repeat` runs every variant 20 times and fails on a single different grade. CI runs it on every push and pull request. The reference server takes 100 ms per payment in these tests, so parallel and overlapping requests really reach it while it is working.
- **Expected status codes** come from draft-ietf-httpapi-idempotency-key-header-09 (section 2.7: 400 missing key, 422 key reused with a different body, 409 in progress) and Spree's Store API docs.
- **Real targets** are run by hand. Their results are kept as dated records in `docs/results/` and never run in CI, because CI makes no calls to outside services.

Two planted bugs need more than counting. In `unsafe-wrong-replay`, the retry is answered with a different id but there is no extra charge, so a count-only checker would pass it. In `unsafe-no-fingerprint`, the IETF draft allows the behaviour, so C2 gives a warning, which fails only with `--strict` (decision 007).

## Which check catches which planted bug

| Variant | Planted bug | Caught by |
|---|---|---|
| `safe` | none | nothing (every check passes) |
| `keyed` | key optional; no key means a new payment | C1 and C4 grade it "Safe only with a key"; C6 reports "duplicates allowed" (Unsafe with `requireKey`) |
| `unsafe-new-key` | ignores the client's key | C1, C2, C3, C4, C5 |
| `unsafe-no-lock` | saves the key after the work, so races go through | C3, C5 |
| `unsafe-no-scope` | keys shared across users | C7 (a security finding) |
| `unsafe-wrong-replay` | one payment, but the retry gets a different id | C1, C4; C5 too when the server is fast (the retry gets a replay instead of 409) |
| `unsafe-no-fingerprint` | different body with a reused key gets the old reply | C2: "Allowed by the draft but risky" (warning), Unsafe with `--strict` (decision 007) |

C8 (key expiry) has no variant of its own. Its self-test runs the safe server with a 400 ms time-to-live and states three different ones: 400 ms must pass, 1000 ms must fail as "expired too early", and 150 ms must fail as "did not expire".

The CI job `action-self-test` runs this repo's own Action (`./action`) twice: on the safe reference server, where it must pass, and on `unsafe-no-lock`, where it must report C3 and C5 as Unsafe and exit 1. The CI job `playwright-fixture` runs `npm run test:playwright`, which checks the fixture against the reference server through Playwright's request context.

## Webhook handler variants

| Variant | Planted bug | Caught by |
|---|---|---|
| `safe` | none | nothing (W1-W4 pass) |
| `unsafe-no-dedupe` | does not remember event ids | W1, W4 |
| `unsafe-late-dedupe` | remembers an event id only after the work is done | W4 (a retry overlapping the first delivery) |
| `unsafe-no-verify` | does not check the signature | W3 |
| `unsafe-stale-ok` | checks the signature but not its age | W3 (old timestamp case) |
| `unsafe-order` | a refund before its order is overwritten by the late success | W2 |

`test/webhook-handler.test.ts` proves each variant behaves as designed. `test/self-test/webhooks.test.ts` runs W1-W4 on every variant (20 times each in `npm run test:repeat`), and also runs a handler with a different signature scheme through a custom signer.

## Setup hook (cart mode)

`ReferenceServer({ carts: true })` is shaped like Spree's Store API: `POST /carts` returns `{ id, token }`, payments go to `/carts/{id}/payments` with the `X-Cart-Token` header, and keys are scoped to the cart. `test/self-test/setup-carts.test.ts` runs C1-C7 on every variant through a declarative setup and expects the same grades as without carts. It also checks C8, a failing setup and a missing value (both Not testable). `test/setup.test.ts` covers the function form (once per case and user), counter functions getting the values, cart mode itself, and config validation.

## Real targets

Real targets are checked by hand on a local copy and never in CI. `test/spree-config.test.ts` only checks the Spree example config's shape and its SQL guard, with no network. `test/cross-check.test.ts` covers the cross-check counter on the reference server: agreement leaves the reason alone; disagreement leads the reason, and the grade still comes from the counter.
