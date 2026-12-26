# 006. Name, licence and visibility

Status: Accepted, 27 Dec 2026

## Context
The tool needs a package name that says what it does, a licence that lets teams use it in CI without legal review, and a decision on when the code becomes public.

## Decision
- **Name:** `idempotency-check`, for both the npm package and the GitHub repository. Checked free on npm on 26 Dec and again on 27 Dec 2026 (registry lookup returned 404).
- **Licence:** MIT.
- **Visibility:** public from the first commit.

## Why
- The name is the term people search for, and it says what the tool does.
- MIT is the usual licence for JavaScript test tooling, and teams can adopt it without review.
- Being public from day 1 means the history, the decision records and the self-test are all open to inspection.

## Consequences
- Everything committed is public, so nothing private goes into the repo.
- The npm name is not reserved until the first publish.
