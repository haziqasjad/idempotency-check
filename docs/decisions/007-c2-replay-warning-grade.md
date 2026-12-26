# 007. C2: a replay for a reused key with a different body is a warning, not a failure

Status: Accepted, 27 Dec 2026

## Context
C2 sends a request, then reuses its key with a changed body. draft-ietf-httpapi-idempotency-key-header-09 section 2.7 suggests the server refuse this with 422. Section 2.4 also allows a server that does not fingerprint request bodies to handle the second request "as a duplicate", which means replaying the first answer. That replay is allowed by the draft, but it misleads the caller: a client that asked for 600 is told that its 500 payment went through.

## Options
1. Grade the replay **Unsafe**, as the original plan did.
2. Grade it **Safe**, because the draft allows it.
3. Grade it with a separate warning grade, and let users who want the stricter rule turn it into a failure.

## Decision
Option 3.
- A new grade, **"Allowed by the draft but risky"**. It is a warning and does not fail the run (exit code 0).
- A `--strict` flag (`strict: true` in the API) turns this grade into **Unsafe**, with the reason marked "failed because of --strict".
- The warning applies only to a real replay: one side effect, and a second reply that matches the first (status and body, minus changing fields, as in [005](005-key-location-and-same-answer.md)). A 2xx answer that differs from the first, with one side effect, stays **Unsafe**, because the stored record may have been silently overwritten. Any extra side effect stays **Unsafe**.

## Why
- Failing behaviour that the draft permits would report false bugs against servers that follow the spec.
- Calling it Safe would hide a real risk for callers.
- A warning shows the risk, and `--strict` lets teams that require body fingerprinting enforce it in CI.

## Consequences
- Reports have five grades. The order, worst first: Unsafe, Allowed by the draft but risky, Not testable, Safe only with a key, Safe.
- The `unsafe-no-fingerprint` reference variant is expected to get the warning grade by default, and Unsafe with `--strict`.
- Later checks can use the same grade for other behaviour the draft allows but that is risky.
