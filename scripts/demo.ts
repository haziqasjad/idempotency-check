// npm run demo: run the checks against the reference server with three planted bugs, and
// against the safe variant, all locally (no Docker, no network). Prints each report, then a
// summary grid. The exit code is 0: finding the planted bugs is the point.
//
//   npm run demo                         reports and summary
//   npm run demo -- --webhooks           also W1-W4 against the reference webhook handler
//   npm run demo -- --markdown docs/sample-report.md --svg docs/demo.svg
//   npm run demo -- --expect             exit 1 if a grade differs from the grid in the README (CI)
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { ReferenceServer, PLANTED, type Variant } from "../reference-server/server.ts";
import { WebhookHandler, WEBHOOK_PLANTED, type WebhookVariant } from "../reference-server/webhook-handler.ts";
import { runChecks } from "../src/core/run.ts";
import { formatConsole } from "../src/core/report/console.ts";
import { formatMarkdown } from "../src/core/report/markdown.ts";
import type { CheckId, Config, Grade, Report } from "../src/core/types.ts";
import { terminalSvg } from "./terminal-svg.ts";

const { values } = parseArgs({
  options: {
    webhooks: { type: "boolean", default: false },
    markdown: { type: "string" },
    svg: { type: "string" },
    color: { type: "boolean" },
    expect: { type: "boolean", default: false },
  },
});
const color = values.color ?? process.stdout.isTTY;

const VARIANTS: { variant: Variant; label: string }[] = [
  { variant: "safe", label: "safe (no planted bug)" },
  { variant: "unsafe-new-key", label: "planted bug: charges again on every retry" },
  { variant: "unsafe-no-lock", label: "planted bug: parallel requests race through" },
  { variant: "unsafe-no-scope", label: "planted bug: keys shared between users" },
];
const CHECKS: CheckId[] = ["C1", "C2", "C3", "C4", "C5", "C6", "C7"];

function apiConfig(base: string): Config {
  return {
    baseUrl: base,
    settleMs: 20,
    users: { alice: { headers: { Authorization: "Bearer alice" } }, bob: { headers: { Authorization: "Bearer bob" } } },
    counter: { url: `${base}/admin/payments?reference={runId}`, path: "count" },
    operations: [{ id: "createPayment", method: "POST", path: "/payments", body: { amount: 500, currency: "usd", reference: "{runId}" }, holdMs: 200 }],
  };
}

const succeeded = { id: "{eventId}", type: "payment_intent.succeeded", data: { object: { id: "pi_{runId}", metadata: { reference: "{runId}" } } } };
const refunded = { id: "{eventId}", type: "charge.refunded", data: { object: { id: "ch_{runId}", payment_intent: "pi_{runId}", metadata: { reference: "{runId}" } } } };
function webhookConfig(base: string): Config {
  return {
    baseUrl: base,
    settleMs: 20,
    counter: { url: `${base}/admin/orders?reference={runId}`, path: "count" },
    webhooks: [{
      id: "stripeWebhook", url: "/webhooks", secret: "whsec_test_reference", event: succeeded, deliveryTimeoutMs: 50,
      outOfOrder: { events: [succeeded, refunded], state: { url: `${base}/admin/orders?reference={runId}`, path: "state" }, expected: "refunded" },
    }],
  };
}

const runs: { label: string; bug: string; report: Report }[] = [];

for (const { variant, label } of VARIANTS) {
  const server = new ReferenceServer({ variant, latencyMs: 100 });
  const base = await server.start();
  try {
    const report = await runChecks(apiConfig(base), { checks: CHECKS });
    report.baseUrl = `reference server, ${label}`;
    runs.push({ label: variant, bug: PLANTED[variant].bug, report });
  } finally {
    await server.stop();
  }
}

if (values.webhooks) {
  for (const variant of ["safe", "unsafe-no-dedupe", "unsafe-no-verify", "unsafe-order"] as WebhookVariant[]) {
    const handler = new WebhookHandler({ variant, latencyMs: 150 });
    const base = await handler.start();
    try {
      const report = await runChecks(webhookConfig(base), { checks: ["W1", "W2", "W3", "W4"] });
      report.baseUrl = `reference webhook handler, ${variant === "safe" ? "safe (no planted bug)" : `planted bug: ${variant}`}`;
      runs.push({ label: `webhook ${variant}`, bug: WEBHOOK_PLANTED[variant].bug, report });
    } finally {
      await handler.stop();
    }
  }
}

for (const r of runs) console.log(`${formatConsole(r.report, { color })}\n`);

// Summary grid: one column per variant, one row per check.
const SHORT: Record<Grade, string> = { Safe: "Safe", "Safe only with a key": "Key needed", "Allowed by the draft but risky": "Risky", Unsafe: "UNSAFE", "Not testable": "n/a" };
const LABEL: Partial<Record<CheckId, string>> = {
  C1: "C1 replay", C2: "C2 new body", C3: "C3 parallel", C4: "C4 lost reply", C5: "C5 overlap", C6: "C6 no key", C7: "C7 two users",
  W1: "W1 same event", W2: "W2 out of order", W3: "W3 bad signature", W4: "W4 timeout retry",
};
const CODE: Record<Grade, string> = { Safe: "32", "Safe only with a key": "33", "Allowed by the draft but risky": "35", Unsafe: "31", "Not testable": "90" };
function grid(useColor: boolean, which = runs.filter((r) => !r.label.startsWith("webhook"))): string {
  const paint = (g: Grade, s: string) => (useColor ? `\x1b[${CODE[g]}m${s}\x1b[0m` : s);
  const heads = which.map((r) => r.label.replace(/^webhook /, "").replace(/^unsafe-/, ""));
  const w = Math.max(10, ...heads.map((h) => h.length)) + 2;
  const checks = [...new Set(which.flatMap((r) => r.report.rows.map((x) => x.check)))];
  const lw = Math.max(...checks.map((c) => (LABEL[c] ?? c).length)) + 2;
  const lines = [`${"".padEnd(lw)}${heads.map((h) => h.padEnd(w)).join("")}`];
  for (const c of checks) {
    const cells = which.map((r) => {
      const g = r.report.rows.find((x) => x.check === c)?.grade;
      return g ? paint(g, SHORT[g].padEnd(w)) : "".padEnd(w);
    });
    lines.push(`${(LABEL[c] ?? c).padEnd(lw)}${cells.join("")}`);
  }
  return lines.join("\n");
}

const summary = grid(color);
console.log(`Summary: each planted bug is caught by its own checks, and the safe server passes.\n\n${summary}\n`);
if (values.webhooks) console.log(`${grid(color, runs.filter((r) => r.label.startsWith("webhook")))}\n`);

if (values.markdown) {
  const parts = ["# Sample report", "", "Generated by `npm run demo`: the checks against the reference server, once with no planted bug and once per planted bug. This is the Markdown report the GitHub Action writes to the job summary.", ""];
  for (const r of runs) parts.push(`### ${r.report.baseUrl}`, "", `_${r.bug}_`, "", formatMarkdown(r.report).replace(/^## idempotency-check\n\n/, ""), "");
  await writeFile(values.markdown, `${parts.join("\n").trimEnd()}\n`);
}
if (values.svg) {
  const text = `\x1b[1m$ npm run demo\x1b[0m\n\nidempotency-check against the reference server: three planted bugs, one safe variant\n\n${grid(true)}\n\n\x1b[90mSafe = one side effect · Key needed = duplicates without a key · UNSAFE = duplicates or a wrong answer with a key\x1b[0m`;
  await writeFile(values.svg, terminalSvg(text, "idempotency-check demo: checks C1 to C7 against a safe reference server and three with planted bugs; each planted bug shows UNSAFE on the checks that catch it"));
}

// The grid shown in the README. CI runs the demo with --expect so the two cannot drift apart.
const EXPECTED: Record<string, Partial<Record<CheckId, Grade>>> = {
  safe: { C1: "Safe", C2: "Safe", C3: "Safe", C4: "Safe", C5: "Safe", C6: "Safe", C7: "Safe" },
  "unsafe-new-key": { C1: "Unsafe", C2: "Unsafe", C3: "Unsafe", C4: "Unsafe", C5: "Unsafe", C6: "Safe only with a key", C7: "Safe" },
  "unsafe-no-lock": { C1: "Safe", C2: "Safe", C3: "Unsafe", C4: "Safe", C5: "Unsafe", C6: "Safe", C7: "Safe" },
  "unsafe-no-scope": { C1: "Safe", C2: "Safe", C3: "Safe", C4: "Safe", C5: "Safe", C6: "Safe", C7: "Unsafe" },
};
if (values.expect) {
  const wrong: string[] = [];
  for (const r of runs) {
    const want = EXPECTED[r.label];
    if (!want) continue;
    for (const [c, g] of Object.entries(want)) {
      const got = r.report.rows.find((x) => x.check === c)?.grade;
      if (got !== g) wrong.push(`${r.label} ${c}: expected ${g}, got ${got ?? "nothing"}`);
    }
  }
  if (wrong.length) {
    console.error(`The demo no longer matches the README:\n  ${wrong.join("\n  ")}`);
    process.exit(1);
  }
  console.log("All grades match the README.");
}
