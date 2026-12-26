// Markdown report, for a GitHub job summary or a pull request comment.
import { GRADE_ORDER } from "../grade.js";
import { CHECK_NAMES, type Grade, type Report } from "../types.js";

const ICON: Record<Grade, string> = {
  Safe: "✅",
  "Safe only with a key": "🔑",
  "Allowed by the draft but risky": "⚠️",
  Unsafe: "❌",
  "Not testable": "⏭️",
};

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function formatMarkdown(report: Report): string {
  const totals = GRADE_ORDER.map((g) => [g, report.rows.filter((r) => r.grade === g).length] as const).filter(([, n]) => n > 0);
  const lines = [
    "## idempotency-check",
    "",
    `Against \`${report.baseUrl}\`${report.strict ? " (strict)" : ""}. ${totals.map(([g, n]) => `${ICON[g]} ${n} ${g}`).join(" · ")}`,
    "",
    "| Operation or webhook | Check | Grade | Why |",
    "|---|---|---|---|",
    ...report.rows.map((r) => `| ${cell(r.operation)} | ${r.check} ${CHECK_NAMES[r.check]} | ${ICON[r.grade]} ${r.grade} | ${cell(r.reason)} |`),
    "",
  ];
  return lines.join("\n");
}
