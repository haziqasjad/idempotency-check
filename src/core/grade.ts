// Observations to grades, per operation and check. Ported from the exactly-once proof of
// concept's grade.ts, where the "with a key" and "without a key" cases decide between Safe,
// Safe only with a key and Unsafe:
//   Safe                 no case failed
//   Safe only with a key cases without a key failed, cases with a key did not
//   Unsafe               a case with a key failed (or the check has no keyless case and failed)
//   Not testable         a case could not run; the reason is shown, never hidden
// Added here (decision 007): "Allowed by the draft but risky", a warning for a case that the
// IETF draft permits but that can mislead a caller. With strict, it becomes Unsafe.
import { addDuplicates, noDuplicates } from "./duplicates.js";
import { RISKY, type CheckId, type Grade, type GradeRow, type Observation } from "./types.js";

export interface GradeOptions {
  /** Turn "Allowed by the draft but risky" into Unsafe. */
  strict?: boolean;
}

export function grade(observations: Observation[], opts: GradeOptions = {}): GradeRow[] {
  const groups = new Map<string, Observation[]>();
  for (const o of observations) {
    const k = `${o.operation}\n${o.check}`;
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  const rows: GradeRow[] = [];
  for (const [k, obs] of groups) {
    const [operation, check] = k.split("\n") as [string, CheckId];
    rows.push(gradeOne(operation, check, obs, !!opts.strict));
  }
  return rows;
}

function gradeOne(operation: string, check: CheckId, obs: Observation[], strict: boolean): GradeRow {
  const dup = obs.reduce((acc, o) => addDuplicates(acc, o.dup), noDuplicates());
  const blocked = obs.filter((o) => o.notTestable);
  // A disagreement between the counter and the cross-check always leads the reason (decision 010).
  const disagree = obs.flatMap((o) => (o.counterDisagreement ? [o.counterDisagreement] : []));
  const prefix = disagree.length ? `${[...new Set(disagree)].join("; ")}; ` : "";
  const row = (grade: Grade, reason: string): GradeRow => ({ operation, check, grade, reason: prefix + reason, dup, observations: obs });

  if (blocked.length > 0) return row("Not testable", blocked.map((o) => o.notTestable).join("; "));

  const keyed = obs.filter((o) => o.keyed);
  const keyless = obs.filter((o) => !o.keyed);
  const failedKeyed = keyed.filter((o) => o.failed);
  const failedKeyless = keyless.filter((o) => o.failed);

  if (failedKeyed.length === 0 && failedKeyless.length === 0) {
    const risky = obs.find((o) => o.risky)?.risky;
    if (risky) return strict ? row("Unsafe", `${risky} (failed because of --strict)`) : row(RISKY, risky);
    return row("Safe", firstNote(obs) ?? "passed");
  }
  if (failedKeyed.length === 0 && (keyed.length > 0 || failedKeyless.every((o) => o.informational))) {
    return row("Safe only with a key", `without a key: ${firstNote(failedKeyless) ?? "failed"}`);
  }
  const failed = failedKeyed.length > 0 ? failedKeyed : failedKeyless;
  return row("Unsafe", firstNote(failed) ?? "failed");
}

const firstNote = (obs: Observation[]) => obs.flatMap((o) => o.notes)[0];

export const GRADE_ORDER: Grade[] = ["Unsafe", RISKY, "Not testable", "Safe only with a key", "Safe"];

/**
 * True when a run graded nothing: no rows, or every row Not testable. Such a run usually means
 * a misconfigured counter or setup, so the CLI, the Action and the Playwright fixture fail it
 * unless allowUntestable is set (decision 011).
 */
export function nothingGraded(rows: GradeRow[]): boolean {
  return rows.every((r) => r.grade === "Not testable");
}

export const NOTHING_GRADED_MESSAGE =
  "nothing was graded: every case was Not testable (check the counter, the setup and the example body)";
