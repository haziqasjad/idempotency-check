// JUnit XML: one test suite per operation, one test case per check.
//   Unsafe                          <failure>
//   Not testable                    <skipped> with the reason
//   Allowed by the draft but risky  passes, with the warning in <system-out>
//   Safe, Safe only with a key      passes (the grade is in <system-out>)
import { CHECK_NAMES, RISKY, type GradeRow, type Report } from "../types.js";

const esc = (s: string) =>
  s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const seconds = (r: GradeRow) => (r.observations.flatMap((o) => o.requests).reduce((t, q) => t + q.ms, 0) / 1000).toFixed(3);

function detail(r: GradeRow): string {
  return r.observations.map((o) => {
    const reqs = o.requests.map((q) => `${q.label} ${q.status} (${q.ms}ms)`).join(", ");
    const lines = [`${o.keyed ? "with key" : "without key"}: ${reqs || "no requests"}; count ${o.count ?? "-"} (intended ${o.intended}); run ${o.runId}`];
    for (const n of o.notes) lines.push(`  - ${n}`);
    if (o.notTestable) lines.push(`  - not testable: ${o.notTestable}`);
    return lines.join("\n");
  }).join("\n");
}

export function formatJunit(report: Report): string {
  const byOp = new Map<string, GradeRow[]>();
  for (const r of report.rows) byOp.set(r.operation, [...(byOp.get(r.operation) ?? []), r]);
  const count = (rows: GradeRow[], g: string) => rows.filter((r) => r.grade === g).length;
  const suites = [...byOp].map(([op, rows]) => {
    const cases = rows.map((r) => {
      const name = esc(`${r.check} ${CHECK_NAMES[r.check]}`);
      const out = `      <system-out>${esc(`Grade: ${r.grade}\n${r.reason}\n\n${detail(r)}`)}</system-out>\n`;
      let inner = "";
      if (r.grade === "Unsafe") inner = `      <failure message="${esc(r.reason)}" type="Unsafe">${esc(detail(r))}</failure>\n`;
      else if (r.grade === "Not testable") inner = `      <skipped message="${esc(r.reason)}"/>\n`;
      else if (r.grade === RISKY) inner = `      <properties><property name="warning" value="${esc(r.reason)}"/></properties>\n`;
      return `    <testcase classname="${esc(op)}" name="${name}" time="${seconds(r)}">\n${inner}${out}    </testcase>`;
    }).join("\n");
    return `  <testsuite name="${esc(op)}" tests="${rows.length}" failures="${count(rows, "Unsafe")}" errors="0" skipped="${count(rows, "Not testable")}" timestamp="${esc(report.startedAt)}">\n${cases}\n  </testsuite>`;
  }).join("\n");
  const total = report.rows.length;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="idempotency-check" tests="${total}" failures="${count(report.rows, "Unsafe")}" errors="0" skipped="${count(report.rows, "Not testable")}">\n${suites}\n</testsuites>\n`;
}
