// M1 self-test: C1 and C2 run against every reference server variant. Each check must turn red
// on the variants with its planted bug and green on safe. Variants whose bug belongs to a later
// check (no-lock to C3/C5, no-scope to C7) must pass C1 and C2: a check that flags them would
// be blaming the wrong bug.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "../../src/core/run.js";
import { createServer } from "node:http";
import type { CheckId, Config, Grade, OperationConfig } from "../../src/core/types.js";
import { VARIANTS, type ReferenceServerOptions, type Variant } from "../../reference-server/server.js";
import { withServer } from "../helpers.js";

const EXPECTED: Record<Variant, Record<"C1" | "C2", Grade>> = {
  safe: { C1: "Safe", C2: "Safe" },
  keyed: { C1: "Safe only with a key", C2: "Safe" },
  "unsafe-new-key": { C1: "Unsafe", C2: "Unsafe" },
  "unsafe-no-lock": { C1: "Safe", C2: "Safe" },
  "unsafe-no-scope": { C1: "Safe", C2: "Safe" },
  "unsafe-wrong-replay": { C1: "Unsafe", C2: "Safe" },
  // Draft-09 section 2.4 allows this replay; it is a warning unless --strict (decision 007).
  "unsafe-no-fingerprint": { C1: "Safe", C2: "Allowed by the draft but risky" },
};

function configFor(base: string, op: Partial<OperationConfig> = {}): Config {
  return {
    baseUrl: base,
    settleMs: 10,
    users: { alice: { headers: { Authorization: "Bearer alice" } } },
    counter: { url: `${base}/admin/payments?reference={runId}`, path: "count" },
    operations: [{ id: "createPayment", method: "POST", path: "/payments", body: { amount: 500, currency: "usd", reference: "{runId}" }, ...op }],
  };
}

async function grades(server: ReferenceServerOptions, op?: Partial<OperationConfig>, strict = false) {
  return withServer(server, async (base) => {
    const report = await runChecks(configFor(base, op), { checks: ["C1", "C2"], strict });
    const by = (c: CheckId) => report.rows.find((r) => r.check === c)!;
    return { C1: by("C1"), C2: by("C2") };
  });
}

describe("C1 and C2 on every variant (key in a header)", () => {
  for (const variant of VARIANTS) {
    test(`${variant}: C1 ${EXPECTED[variant].C1}, C2 ${EXPECTED[variant].C2}`, async () => {
      const g = await grades({ variant });
      assert.equal(g.C1.grade, EXPECTED[variant].C1, `C1: ${g.C1.reason}`);
      assert.equal(g.C2.grade, EXPECTED[variant].C2, `C2: ${g.C2.reason}`);
    });
  }
});

describe("C1 and C2 with the key in a body field (payment_id)", () => {
  const bodyKey: Partial<OperationConfig> = { key: { in: "body", path: "payment_id" } };
  for (const variant of ["safe", "unsafe-new-key", "unsafe-wrong-replay", "unsafe-no-fingerprint"] as const) {
    test(`${variant}: same grades as with a header`, async () => {
      const g = await grades({ variant, keyIn: "body" }, bodyKey);
      assert.equal(g.C1.grade, EXPECTED[variant].C1, `C1: ${g.C1.reason}`);
      assert.equal(g.C2.grade, EXPECTED[variant].C2, `C2: ${g.C2.reason}`);
    });
  }
});

describe("what the report says", () => {
  test("unsafe-new-key: C1 reports the extra charge as D1", async () => {
    const g = await grades({ variant: "unsafe-new-key" });
    assert.equal(g.C1.dup.D1, 2, "one extra with a key, one extra without");
    assert.match(g.C1.reason, /2 side effects for one intended/);
  });

  test("unsafe-wrong-replay: C1 reports D5 and names the field that changed", async () => {
    const g = await grades({ variant: "unsafe-wrong-replay" });
    assert.equal(g.C1.dup.D5, 1);
    assert.equal(g.C1.dup.D1, 0);
    assert.match(g.C1.reason, /body\.id/);
  });

  test("unsafe-wrong-replay passes C1 when the user marks id as a changing field", async () => {
    const g = await grades({ variant: "unsafe-wrong-replay" }, { changingFields: ["id"] });
    assert.equal(g.C1.grade, "Safe");
  });

  test("safe: C1 notes that a request without a key is refused", async () => {
    const g = await grades({ variant: "safe" });
    const keyless = g.C1.observations.find((o) => !o.keyed)!;
    assert.match(keyless.notes.join(" "), /refused without a key \(400\)/);
  });

  test("unsafe-no-fingerprint: C2 warns that the draft allows the replay, and why it is risky", async () => {
    const g = await grades({ variant: "unsafe-no-fingerprint" });
    assert.match(g.C2.reason, /draft-09 section 2\.4 allows this/);
    assert.match(g.C2.reason, /told its changed request went through/);
  });

  test("--strict: the warning becomes Unsafe; nothing else changes", async () => {
    for (const variant of VARIANTS) {
      const g = await grades({ variant }, undefined, true);
      const want = (x: Grade): Grade => (x === "Allowed by the draft but risky" ? "Unsafe" : x);
      assert.equal(g.C1.grade, want(EXPECTED[variant].C1), `${variant} C1`);
      assert.equal(g.C2.grade, want(EXPECTED[variant].C2), `${variant} C2`);
    }
  });

  test("a 2xx that is not a replay of the first answer stays Unsafe (possible silent overwrite)", async () => {
    // One record per reference, overwritten by each request: one side effect, new answer.
    const records = new Map<string, unknown>();
    const srv = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const url = new URL(req.url ?? "/", "http://x");
        if (req.method === "GET") {
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ count: records.has(url.searchParams.get("reference") ?? "") ? 1 : 0 }));
        }
        const body = JSON.parse(raw) as { reference: string };
        records.set(body.reference, body);
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      const config = configFor(base);
      config.counter = { url: `${base}/count?reference={runId}`, path: "count" };
      const report = await runChecks(config, { checks: ["C2"] });
      assert.equal(report.rows[0]!.grade, "Unsafe");
      assert.match(report.rows[0]!.reason, /possible silent overwrite/);
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  test("a counter that never sees the side effect makes the checks Not testable, not Safe", async () => {
    const g = await grades({ variant: "safe" }, { body: { amount: 500, currency: "usd", reference: "no-run-id-here" } });
    assert.equal(g.C1.grade, "Not testable");
    assert.match(g.C1.reason, /counter saw no side effect/);
    assert.equal(g.C2.grade, "Not testable");
  });

  test("a failing first request is Not testable, with the status", async () => {
    const g = await grades({ variant: "safe" }, { body: { amount: -5, currency: "usd", reference: "{runId}" } });
    assert.equal(g.C1.grade, "Not testable");
    assert.match(g.C1.reason, /failed with 400/);
  });

  test("a count function works as well as a count URL", () =>
    withServer({ variant: "unsafe-new-key" }, async (base, server) => {
      const config = configFor(base);
      config.counter = { count: ({ runId }) => server.allPayments().filter((p) => p.reference === runId).length };
      const report = await runChecks(config, { checks: ["C1"] });
      assert.equal(report.rows[0]!.grade, "Unsafe");
    }));

  test("method and path can come from the OpenAPI spec", () =>
    withServer({ variant: "safe" }, async (base) => {
      const config = configFor(base);
      config.spec = "reference-server/openapi.yaml";
      const { method: _m, path: _p, ...op } = config.operations![0]!;
      config.operations = [op];
      const report = await runChecks(config, { checks: ["C1"] });
      assert.equal(report.rows[0]!.grade, "Safe");
    }));
});
