# How the checker itself is tested

- **Planted bugs are the main test.** The reference server (`reference-server/`) has a safe variant and one unsafe variant per planted bug. Each check must turn red on the variant with its bug and green on the safe one. This is the checker's own mutation test.
- **The reference server is tested first.** `test/reference-server.test.ts` proves each variant behaves as designed: safe follows the rules, and each unsafe variant breaks only its own rule. Each test cites the draft section or Spree doc it relies on.
- **Unit tests** cover grading, reply comparison, counting and report output, using recorded observations and no network.
- **Repeat runs** for the timing checks (C3, C4, C5): `npm run test:repeat` runs every variant 20 times and fails on a single different grade. CI runs it on every push and pull request. The reference server takes 100 ms per payment in these tests, so parallel and overlapping requests really reach it while it is working.
- **Expected status codes** come from draft-ietf-httpapi-idempotency-key-header-09 (section 2.7: 400 missing key, 422 key reused with a different body, 409 in progress) and Spree's Store API docs.
- **Real targets** are run by hand. Their results are kept as dated records in `docs/results/` and never run in CI, because CI makes no calls to outside services.

## Which check catches which planted bug

| Variant | Planted bug | Caught by |
|---|---|---|
| `safe` | none | nothing (every check passes) |
| `keyed` | key optional; no key means a new payment | C1 grades it "Safe only with a key"; C6 |
| `unsafe-new-key` | ignores the client's key | C1, C2, C3, C4, C5 |
| `unsafe-no-lock` | saves the key after the work, so races go through | C3, C5 |
| `unsafe-no-scope` | keys shared across users | C7 |
| `unsafe-wrong-replay` | one payment, but the retry gets a different id | C1, C4; C5 too when the server is fast (the retry gets a replay instead of 409) |
| `unsafe-no-fingerprint` | different body with a reused key gets the old reply | C2: "Allowed by the draft but risky" (warning), Unsafe with `--strict` (decision 007) |
