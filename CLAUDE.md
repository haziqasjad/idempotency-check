# idempotency-check: notes for contributors and coding agents

This repository is public. Everything committed (code, docs, commit messages, issues) is public.

## Stack
- TypeScript on Node 22 or later, ESM. One npm package with a CLI, a Playwright fixture export and a composite GitHub Action, all sharing `src/core`.
- Tests use `node:test` through `tsx`: `npm test`. Typecheck with `npm run typecheck`.
- Keep runtime dependencies few. Use built-ins (`fetch`, `node:http`, `node:test`, `node:util` parseArgs) before adding a package.
- No Python, no paid services, and no AI model or AI API anywhere in the tool or its tests.

## Layout
- `src/core/`: spec loading, config, request sending, keys, counter (oracle), checks (one file per check), grading, reports.
- `reference-server/`: the self-test target. `safe` follows the rules; each `unsafe-*` variant has exactly one **planted bug**. Use the words "planted bug" for these.
- `test/`: unit tests, the reference server's own tests, and `test/self-test/`, which runs real checks against every variant.
- `docs/decisions/`: numbered decision records. Do not change an accepted decision without a new record.

## Rules for changes
- Every check must have a self-test: red on the variant with its planted bug, green on `safe`.
- Expected status codes cite their source (IETF draft section or vendor doc) in a test name or comment.
- Side effects are counted by the user's counter, never inferred from the API's replies.
- A case that cannot run is graded "Not testable" with its reason. Never hide it or count it as a pass.
- New design choices get a decision record, and the maintainer decides them.
