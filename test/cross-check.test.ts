// The cross-check counter (decision 010): grades come from the counter; a disagreement with
// the cross-check always leads the reason.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "../src/core/run.js";
import type { Config } from "../src/core/types.js";
import { withServer } from "./helpers.js";

const config = (base: string, offBy: number): Config => ({
  baseUrl: base,
  settleMs: 10,
  users: { alice: { headers: { Authorization: "Bearer alice" } } },
  counter: { url: `${base}/admin/payments?reference={runId}` },
  crossCheck: {
    count: async ({ runId }) => {
      const r = (await (await fetch(`${base}/admin/payments?reference=${runId}`)).json()) as { count: number };
      return r.count + offBy;
    },
  },
  operations: [{ id: "createPayment", method: "POST", path: "/payments", body: { amount: 500, currency: "usd", reference: "{runId}" } }],
});

test("counters that agree leave the reason as it is", () =>
  withServer({ variant: "safe" }, async (base) => {
    const report = await runChecks(config(base, 0), { checks: ["C1", "C2"] });
    for (const r of report.rows) {
      assert.equal(r.grade, "Safe");
      assert.doesNotMatch(r.reason, /disagree/);
    }
  }));

test("counters that disagree are reported first; the grade still comes from the counter", () =>
  withServer({ variant: "safe" }, async (base) => {
    const report = await runChecks(config(base, 1), { checks: ["C1"] });
    const row = report.rows[0]!;
    assert.equal(row.grade, "Safe");
    assert.match(row.reason, /^counters disagree: counter 1, cross-check 2; /);
    assert.ok(row.observations.some((o) => o.counterDisagreement));
  }));

test("a planted bug is still caught, and the disagreement shown", () =>
  withServer({ variant: "unsafe-new-key" }, async (base) => {
    const report = await runChecks(config(base, -1), { checks: ["C1"] });
    const row = report.rows[0]!;
    assert.equal(row.grade, "Unsafe");
    assert.match(row.reason, /^counters disagree: counter 2, cross-check 1; 2 side effects/);
  }));
