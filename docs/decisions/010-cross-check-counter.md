# 010. A cross-check counter

Status: Accepted, 27 Dec 2026

## Context
The counter is the oracle ([003](003-counting-side-effects.md)). For a real target such as Spree, the counter the tool can always use is the app's own read API (for example the customer's orders), so the app partly grades itself. A database count is stricter, but most users of the tool cannot reach the database.

## Options
1. API counter only.
2. Database counter only.
3. Both: the counter as the default, plus an optional second counter read next to it.

## Decision
Option 3.
- `crossCheck` (on an operation or for the whole config) is a second counter, in the same form as `counter`: a URL or a function. It receives the same setup values.
- Grades come from `counter`, as before. When the two counts differ in a case, the reason for that check starts with `counters disagree: counter N, cross-check M`, and the observation records it. Reports show the reason as usual.
- For Spree, the counter uses Spree's Store API and the cross-check counts rows in its database through `psql` in the local Docker stack.

## Why
- Keeps the default usable by anyone (option 1), while letting a target with database access prove that the API count is honest.
- A disagreement is reported, not settled silently: it is itself a finding worth looking at.

## Consequences
- The Spree database queries depend on Spree 6.1.1 table names, so the image is pinned to that version.
- The database counter accepts only plain tokens and test emails into its SQL.
