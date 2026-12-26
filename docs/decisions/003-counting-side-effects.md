# 003. How side effects are counted

Status: Accepted, 27 Dec 2026

## Context
A check passes only if a retried or duplicated request causes exactly one side effect. The API's own reply cannot grade itself. A server that charges twice can still answer the retry with a tidy replay. So the count needs to come from somewhere other than the replies.

## Options
1. Trust the replies (status codes, `Idempotent-Replayed` headers).
2. Ship database drivers and read the user's tables.
3. Let the user supply a counter: a URL that returns a count, or a function.

## Decision
Option 3. The user gives one of these per run (and can override it per operation):
- a **count URL**, for example `GET /admin/orders?ref={runId}`, with a JSON path to the number; or
- a **TypeScript function** `count(ctx) => number | Promise<number>` in the config. It may query a database with whatever client the user already has.

No database drivers ship with the tool. The docs give a SQL recipe.

Every case tags its requests with a fresh run id (placed where the user's example body says `{runId}`), so the count covers only that case. Counts are read twice after a short wait, so that late writes are seen.

## Why
- Replies cannot be the oracle (option 1). That is the bug being looked for.
- Database drivers (option 2) would make the package heavy and still not cover every database. A function hook covers all of them.
- A count URL covers the common case where an admin or list endpoint already exists.

## Consequences
- Setup is partly white-box: the user must know where the side effect lands.
- If the counter sees nothing after a successful request, the check reports **Not testable** with that reason, not a pass.
