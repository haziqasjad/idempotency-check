# 002. Language, runtime and packaging

Status: Accepted, 27 Dec 2026

## Context
The tool runs in three ways: a CLI, a Playwright fixture and a GitHub Action. These should share one core so that the checks behave the same wherever they run.

## Options
1. TypeScript on Node, one npm package.
2. Python, packaged for PyPI, close to Schemathesis.
3. Java, close to RestAssured users.
4. Separate packages per entry point (core, CLI, fixture).

## Decision
TypeScript on Node 22 or later, published as **one npm package**. The package contains the CLI (`npx idempotency-check`), a Playwright fixture export and a composite GitHub Action that runs the CLI.

## Why
- Playwright fixtures are written in TypeScript or JavaScript, so a Node core gets the fixture with no bridge.
- One package means the CLI, the fixture and the Action can never disagree about a check.
- Node 22 has `fetch`, `node:test` and parallel HTTP built in, so the tool needs very few dependencies.
- TypeScript is the maintainer's strongest language, which keeps the code reviewable and the release date realistic.

## Consequences
- No Python in v0.1. A Schemathesis custom-check plugin comes later.
- A short Java + RestAssured usage example can come in v0.2 without a rewrite, because it only calls the CLI or reads its JSON report.
- Node 20 and earlier are not supported.
