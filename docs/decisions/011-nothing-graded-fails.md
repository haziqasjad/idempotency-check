# 011. A run that graded nothing fails

Status: Accepted, 27 Dec 2026

## Context
A case that cannot run is graded Not testable, with its reason. Until now, Not testable never changed the exit code. So a run where *every* case was Not testable exited 0. That happens with a misconfigured counter (wrong URL, a count returned as a string), a broken setup or a wrong example body. In CI that is a green tick for a run that checked nothing, which is worse than having no check, because the team trusts it.

## Options
1. Keep exit 0 and document a guard step.
2. Fail when *any* case is Not testable.
3. Fail only when *nothing at all* could be graded, with a way to opt out.

## Decision
Option 3.
- When every graded row is Not testable, or there are no rows, the CLI prints `nothing was graded ...` and exits **2**, the same code as a config or usage error, and distinct from 1 (Unsafe). An Unsafe grade still wins and exits 1.
- Runs where only some cases are Not testable pass as before. A check that does not apply to an endpoint, such as C7 with one user, is normal.
- `--allow-untestable`, or `allowUntestable: true` in the config, restores the old behaviour.
- The GitHub Action (input `allow-untestable`) and the Playwright fixture (`check()`, option `allowUntestable`) behave the same way. The fixture's `run()` never throws for it, as before.

## Why
- Failing only on "nothing graded" catches the broken-oracle case without making teams switch the tool off over checks that legitimately do not apply. Other test runners take the same stance: a run that collected no tests fails.
- Exit code 2 already means "fix your setup", which is what this is.

## Consequences
- The usage guide's CI guard step for this case is no longer needed and is removed.
- CI runs the Action against a config whose counter does not exist and expects exit code 2.
