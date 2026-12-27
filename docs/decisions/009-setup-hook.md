# 009. A per-case setup hook

Status: Accepted, 27 Dec 2026

## Context
Some APIs nest the call under test inside a resource that each test case has to create first. Spree's Store API is one: adding an item, a payment or completing an order all go to `/carts/{id}/...`, with the cart's token in a header, and Spree scopes idempotency keys to that token. The checks need a fresh cart per case, and a separate cart per user for C7. Until now a case could only be told apart by `{runId}` in the request.

## Options
1. Users create the resource themselves and hard-code its id. Every case then shares one cart, so counts mix and C7 cannot work.
2. A setup hook that runs before each case and returns values to fill into the request.
3. A general multi-step "scenario" language.

## Decision
Option 2.
- `setup` can be set on an operation or once for the whole config. It takes one of two forms:
  - a declarative request, `{ method, path, body, headers, extract: { cartId: "id", cartToken: "token" } }`, which also works in JSON configs;
  - a function, `(ctx) => values`, for longer setups. Its `ctx.send` goes through the tool's own transport.
- It runs once per case and per user, before that user's first request in the case. It is sent with that user's auth headers and goes straight to the server, never through the fault proxy.
- The values fill `{name}` placeholders, the same way `{runId}` does, in the operation's path, headers and body, and in the counter's URL and headers. A counter function gets them as `ctx.vars`.
- Counting reads the counter once per set-up user in the case and adds the counts up, so C7 counts both users' carts.
- When setup fails (a non-2xx reply, a missing value or an error in the function), the case is graded **Not testable**, with the reason. A broken setup says nothing about the API under test.
- Config validation reports any `{name}` that neither the tool nor a declarative setup provides. A config with a setup hook no longer needs `{runId}` in the request.

## Why
- It covers Spree's cart model and similar APIs with one small, general mechanism.
- The declarative form keeps simple cases out of code. The function form leaves complex flows to the user without the tool growing a scenario language (option 3).

## Consequences
- Webhook checks have no setup step. One can be added the same way if a target needs it.
- The reference server has a cart mode, shaped like Spree, and the full self-test runs through it with every planted bug.
