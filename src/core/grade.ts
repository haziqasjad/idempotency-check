// Observations to grades, per operation and check. Ported from the exactly-once proof of
// concept's grade.ts, where the "with a key" and "without a key" cases decide between Safe,
// Safe only with a key and Unsafe:
//   Safe                 no case failed
//   Safe only with a key cases without a key failed, cases with a key did not
//   Unsafe               a case with a key failed (or the check has no keyless case and failed)
//   Not testable         a case could not run; the reason is shown, never hidden
import { addDuplicates, noDuplicates } from "./duplicates.js";
import type { CheckId, Grade, GradeRow, Observation } from "./types.js";

export function grade(observations: Observation[]): GradeRow[] {
  const groups = new Map<string, Observation[]>();
  for (const o of observations) {
    const k = `${o.operation}\n${o.check}`;
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  const rows: GradeRow[] = [];
  for (const [k, obs] of groups) {
    const [operation, check] = k.split("\n") as [string, CheckId];
    rows.push(gradeOne(operation, check, obs));
  }
  return rows;
}

function gradeOne(operation: string, check: CheckId, obs: Observation[]): GradeRow {
  const dup = obs.reduce((acc, o) => addDuplicates(acc, o.dup), noDuplicates());
  const blocked = obs.filter((o) => o.notTestable);
  const row = (grade: Grade, reason: string): GradeRow => ({ operation, check, grade, reason, dup, observations: obs });

  if (blocked.length > 0) return row("Not testable", blocked.map((o) => o.notTestable).join("; "));

  const keyed = obs.filter((o) => o.keyed);
  const keyless = obs.filter((o) => !o.keyed);
  const failedKeyed = keyed.filter((o) => o.failed);
  const failedKeyless = keyless.filter((o) => o.failed);

  if (failedKeyed.length === 0 && failedKeyless.length === 0) {
    return row("Safe", firstNote(obs) ?? "passed");
  }
  if (failedKeyed.length === 0 && keyed.length > 0) {
    return row("Safe only with a key", `without a key: ${firstNote(failedKeyless) ?? "failed"}`);
  }
  const failed = failedKeyed.length > 0 ? failedKeyed : failedKeyless;
  return row("Unsafe", firstNote(failed) ?? "failed");
}

const firstNote = (obs: Observation[]) => obs.flatMap((o) => o.notes)[0];

export const GRADE_ORDER: Grade[] = ["Unsafe", "Not testable", "Safe only with a key", "Safe"];
