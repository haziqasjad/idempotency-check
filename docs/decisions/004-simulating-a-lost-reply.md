# 004. How a lost reply is simulated

Status: **Proposed, waiting for a decision.** The plan describes this choice, but it is not yet in the list of decided choices.

## Context
Check C4 (and the MCP adapter) needs this situation: the server ran the request, but the reply never reached the client, so the client retries with the same key. That has to be reproduced against a real server.

## Options
1. **A local HTTP proxy** between the checker and the server. It forwards the request, waits until the upstream reply has fully arrived (so the server has finished), then drops the connection or holds the reply past the client's timeout.
2. A mock or stub of the server that pretends the reply was lost.
3. Client-side abort only (cancel the request after sending it).

## Proposed decision
Option 1, a local proxy that drops the reply only after the server has answered. It is a port of the proof of concept's stdio fault proxy, moved to HTTP.

## Why
- A mock (option 2) tests the mock, not the user's server.
- A client-side abort (option 3) cannot know whether the server finished, so some runs would test "request never arrived" instead of "reply lost". That makes the result flaky.
- Waiting for the full upstream reply means the side effect has already happened before the drop. Each run tests the case it claims to test.

## Consequences
- The proxy listens on a local port, and the checker sends C4 traffic through it.
- The same proxy serves C5 (holding a slow reply while a retry overlaps it).
