// Plain-text report for a terminal.
import { GRADE_ORDER } from "../grade.js";
import { CHECK_NAMES, type Grade, type Report } from "../types.js";

export interface ConsoleOptions {
  color?: boolean;
  /** Show every request of every case. */
  verbose?: boolean;
}

const COLORS: Record<Grade, string> = {
  Safe: "32",
  "Safe only with a key": "33",
  "Allowed by the draft but risky": "35",
  Unsafe: "31",
  "Not testable": "90",
};

export function formatConsole(report: Report, opts: ConsoleOptions = {}): string {
  const paint = (g: Grade, s: string) => (opts.color ? `\x1b[${COLORS[g]}m${s}\x1b[0m` : s);
  const lines: string[] = [`idempotency-check against ${report.baseUrl}${report.strict ? " (strict)" : ""}`, ""];
  const byOp = new Map<string, Report["rows"]>();
  for (const r of report.rows) byOp.set(r.operation, [...(byOp.get(r.operation) ?? []), r]);

  const nameWidth = Math.max(...report.rows.map((r) => `${r.check} ${CHECK_NAMES[r.check]}`.length), 10);
  const gradeWidth = Math.max(...GRADE_ORDER.map((g) => g.length));
  for (const [op, rows] of byOp) {
    lines.push(op);
    for (const r of rows) {
      const name = `${r.check} ${CHECK_NAMES[r.check]}`.padEnd(nameWidth);
      lines.push(`  ${name}  ${paint(r.grade, r.grade.padEnd(gradeWidth))}  ${r.reason}`);
      if (opts.verbose) {
        for (const o of r.observations) {
          const reqs = o.requests.map((q) => `${q.label} ${q.status} (${q.ms}ms)`).join(", ");
          lines.push(`      ${o.keyed ? "with key   " : "without key"}  ${reqs}; count ${o.count ?? "-"}; run ${o.runId}`);
          for (const n of o.notes) lines.push(`      - ${n}`);
          if (o.notTestable) lines.push(`      - not testable: ${o.notTestable}`);
        }
      }
    }
    lines.push("");
  }
  const totals = GRADE_ORDER.map((g) => [g, report.rows.filter((r) => r.grade === g).length] as const).filter(([, n]) => n > 0);
  lines.push(totals.map(([g, n]) => paint(g, `${n} ${g}`)).join(", "));
  return lines.join("\n");
}
