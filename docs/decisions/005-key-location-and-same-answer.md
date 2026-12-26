# 005. Where the key lives, and what "same answer" ignores

Status: **Proposed, waiting for a decision.** The plan describes this choice, but it is not yet in the list of decided choices.

## Context
Most APIs send the key in a header (`Idempotency-Key`, per the IETF draft and Spree). Some dedupe on a client-supplied body field instead, for example Hyperswitch's `payment_id`. C1 also needs a rule for when a replayed answer counts as the "same" as the first.

## Options for the key
1. Header only.
2. Header (default `Idempotency-Key`, name configurable) or a body field (a path into the JSON body), chosen per operation.

## Options for "same answer"
1. Byte-for-byte equal body and status.
2. Equal status and equal JSON body, leaving out fields the user marks as changing (dot paths such as `meta.request_id`). Headers are not compared.

## Proposed decision
Key: option 2. Same answer: option 2.

## Why
- Header-only would rule out body-field APIs such as Hyperswitch, one of the planned real targets.
- draft-ietf-httpapi-idempotency-key-header-09 section 2.6 asks only for a response "consistent with the request being completed", not an identical one. Some servers legitimately regenerate a timestamp or request id. Letting the user list those fields keeps C1 strict about everything else, including the resource id.
- Headers such as `Date` and request ids always differ, so they are not compared.

## Consequences
- When the key is a body field, C2 changes another field, never the key itself.
- Every ignored field is printed in the report, so a reader can see what was left out.
