# 008. How the GitHub Action shows results, and how it pins actions

Status: Accepted, 27 Dec 2026

## Context
The GitHub Action runs the CLI and has to show the results somewhere on GitHub. GitHub has no built-in viewer for JUnit files. Third-party actions can show them as test results, but every action the Action uses runs with the user's token and sees the user's code.

## Options
1. Job summary (the Markdown report) and an uploaded artifact (JSON, JUnit, Markdown) only.
2. Always use a third-party JUnit viewer.
3. Option 1 by default, plus an opt-in input for a third-party JUnit viewer.

## Decision
Option 3.
- By default the Action writes the Markdown report to the job summary and uploads the reports folder as an artifact. These use only GitHub's own actions.
- The input `test-reporter: "true"` adds [dorny/test-reporter](https://github.com/dorny/test-reporter) to show the JUnit report. With its defaults, it writes to the job summary and needs no extra permissions.
- Every action used inside `action/action.yml` is pinned to a full commit SHA, with the version in a comment: `actions/setup-node` v7.2.0, `actions/upload-artifact` v7.0.2, `dorny/test-reporter` v3.3.3.

## Why
- The default adds no third-party code to a user's workflow.
- Users who want test results shown in the GitHub UI can turn the viewer on in one line.
- A full SHA cannot be moved to different code after review, unlike a tag.

## Consequences
- Updating a pinned action means changing its SHA and comment by hand, after reading what changed.
- Until the package is on npm, the Action builds the checker from its own source on each run (`npm ci`, `npm run build`, about 20 seconds).
