// M2 self-test: C3 (parallel), C4 (lost reply) and C5 (overlapping retry) against every
// reference server variant. The server takes 100 ms per payment, so parallel and overlapping
// requests really reach it while it is working.
// The timing checks must give the same grade on every run: set IDEM_REPEAT=20 (npm run
// test:repeat) to run each variant 20 times. One different grade fails the test.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "../../src/core/run.js";
import type { CheckId, Config, Grade, OperationConfig } from "../../src/core/types.js";
import { VARIANTS, type ReferenceServerOptions, type Variant } from "../../reference-server/server.js";
import { withServer } from "../helpers.js";

const REPEAT = Math.max(1, Number(process.env.IDEM_REPEAT ?? 1));
type M2 = "C3" | "C4" | "C5";

const EXPECTED: Record<Variant, Record<M2, Grade>> = {
  safe: { C3: "Safe", C4: "Safe", C5: "Safe" },
  keyed: { C3: "Safe", C4: "Safe only with a key", C5: "Safe" },
  "unsafe-new-key": { C3: "Unsafe", C4: "Unsafe", C5: "Unsafe" },
  "unsafe-no-lock": { C3: "Unsafe", C4: "Safe", C5: "Unsafe" },
  "unsafe-no-scope": { C3: "Safe", C4: "Safe", C5: "Safe" },
  "unsafe-wrong-replay": { C3: "Safe", C4: "Unsafe", C5: "Safe" },
  "unsafe-no-fingerprint": { C3: "Safe", C4: "Safe", C5: "Safe" },
};

function configFor(base: string, op: Partial<OperationConfig> = {}): Config {
  return {
    baseUrl: base,
    settleMs: 10,
    users: { alice: { headers: { Authorization: "Bearer alice" } } },
    counter: { url: `${base}/admin/payments?reference={runId}`, path: "count" },
    operations: [{
      id: "createPayment", method: "POST", path: "/payments",
      body: { amount: 500, currency: "usd", reference: "{runId}" },
      holdMs: 200, ...op,
    }],
  };
}

async function gradesM2(server: ReferenceServerOptions, op?: Partial<OperationConfig>) {
  return withServer({ latencyMs: 100, ...server }, async (base) => {
    const report = await runChecks(configFor(base, op), { checks: ["C3", "C4", "C5"] });
    const by = (c: CheckId) => report.rows.find((r) => r.check === c)!;
    return { C3: by("C3"), C4: by("C4"), C5: by("C5") };
  });
}

describe(`C3, C4 and C5 on every variant (x${REPEAT})`, () => {
  for (const variant of VARIANTS) {
    const want = EXPECTED[variant];
    test(`${variant}: C3 ${want.C3}, C4 ${want.C4}, C5 ${want.C5}`, async () => {
      for (let i = 1; i <= REPEAT; i++) {
        const g = await gradesM2({ variant });
        for (const c of ["C3", "C4", "C5"] as const) {
          assert.equal(g[c].grade, want[c], `run ${i} of ${REPEAT}, ${c}: ${g[c].reason}`);
        }
      }
    });
  }
});

describe("C3-C5 with the key in a body field", () => {
  for (const variant of ["safe", "unsafe-no-lock", "unsafe-wrong-replay"] as const) {
    test(`${variant}: same grades as with a header`, async () => {
      const g = await gradesM2({ variant, keyIn: "body" }, { key: { in: "body", path: "payment_id" } });
      for (const c of ["C3", "C4", "C5"] as const) assert.equal(g[c].grade, EXPECTED[variant][c], `${c}: ${g[c].reason}`);
    });
  }
});

describe("what the report says", () => {
  test("safe: C3 counts the 409s, C5 sees 409 with Retry-After", async () => {
    const g = await gradesM2({ variant: "safe" });
    assert.match(g.C3.reason, /one side effect from 5 requests at once; 0 replayed, 4 got 409/);
    assert.match(g.C5.reason, /409 with Retry-After: 1/);
  });

  test("unsafe-no-lock: C3 reports 5 side effects from 5 requests as D1 x4", async () => {
    const g = await gradesM2({ variant: "unsafe-no-lock" });
    assert.equal(g.C3.dup.D1, 4);
    assert.match(g.C3.reason, /5 requests at once made 5 side effects/);
    assert.match(g.C5.reason, /^overlapping retry made 2 side effects/);
  });

  test("unsafe-wrong-replay: C4 says the retry was told something other than the lost reply", async () => {
    const g = await gradesM2({ variant: "unsafe-wrong-replay" });
    assert.match(g.C4.reason, /other than the lost reply: body\.id/);
    assert.equal(g.C4.dup.D5, 1);
  });

  test("on a fast server C5 still overlaps the held reply, and expects the same answer", async () => {
    const g = await gradesM2({ variant: "safe", latencyMs: 0 });
    assert.equal(g.C5.grade, "Safe");
    assert.match(g.C5.reason, /same answer as the first request/);
    const w = await gradesM2({ variant: "unsafe-wrong-replay", latencyMs: 0 });
    assert.equal(w.C5.grade, "Unsafe", "a replay with a different id is caught when the server is fast");
  });

  test("parallel sets how many requests C3 sends", async () => {
    const g = await gradesM2({ variant: "unsafe-no-lock" }, { parallel: 3 });
    assert.equal(g.C3.observations[0]!.count, 3);
  });
});
