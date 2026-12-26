// M3 self-test: C6 (no key), C7 (same key from two users) and C8 (key expiry, opt-in).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "../../src/core/run.js";
import type { CheckId, Config, Grade, OperationConfig } from "../../src/core/types.js";
import { VARIANTS, type ReferenceServerOptions, type Variant } from "../../reference-server/server.js";
import { withServer } from "../helpers.js";

const EXPECTED: Record<Variant, Record<"C6" | "C7", Grade>> = {
  safe: { C6: "Safe", C7: "Safe" },
  keyed: { C6: "Safe only with a key", C7: "Safe" },
  "unsafe-new-key": { C6: "Safe only with a key", C7: "Safe" },
  "unsafe-no-lock": { C6: "Safe", C7: "Safe" },
  "unsafe-no-scope": { C6: "Safe", C7: "Unsafe" },
  "unsafe-wrong-replay": { C6: "Safe", C7: "Safe" },
  "unsafe-no-fingerprint": { C6: "Safe", C7: "Safe" },
};

function configFor(base: string, op: Partial<OperationConfig> = {}): Config {
  return {
    baseUrl: base,
    settleMs: 10,
    users: { alice: { headers: { Authorization: "Bearer alice" } }, bob: { headers: { Authorization: "Bearer bob" } } },
    counter: { url: `${base}/admin/payments?reference={runId}`, path: "count" },
    operations: [{ id: "createPayment", method: "POST", path: "/payments", body: { amount: 500, currency: "usd", reference: "{runId}" }, ...op }],
  };
}

async function run(server: ReferenceServerOptions, checks: CheckId[], op?: Partial<OperationConfig>, edit?: (c: Config) => void) {
  return withServer(server, async (base) => {
    const config = configFor(base, op);
    edit?.(config);
    const report = await runChecks(config, { checks });
    return (c: CheckId) => report.rows.find((r) => r.check === c)!;
  });
}

describe("C6 and C7 on every variant", () => {
  for (const variant of VARIANTS) {
    test(`${variant}: C6 ${EXPECTED[variant].C6}, C7 ${EXPECTED[variant].C7}`, async () => {
      const by = await run({ variant }, ["C6", "C7"]);
      assert.equal(by("C6").grade, EXPECTED[variant].C6, `C6: ${by("C6").reason}`);
      assert.equal(by("C7").grade, EXPECTED[variant].C7, `C7: ${by("C7").reason}`);
    });
  }
});

describe("C6", () => {
  test("safe: reported as key required (400, draft-09 section 2.7)", async () => {
    const by = await run({ variant: "safe" }, ["C6"]);
    assert.match(by("C6").reason, /key required: refused with 400/);
  });
  test("keyed: reported as duplicates allowed, which does not fail the run", async () => {
    const by = await run({ variant: "keyed" }, ["C6"]);
    assert.match(by("C6").reason, /duplicates allowed: 2 side effects/);
  });
  test("keyed with requireKey: Unsafe", async () => {
    const by = await run({ variant: "keyed" }, ["C6"], { requireKey: true });
    assert.equal(by("C6").grade, "Unsafe");
    assert.match(by("C6").reason, /marked requireKey/);
  });
});

describe("C7", () => {
  test("unsafe-no-scope: a security finding that names both users", async () => {
    const by = await run({ variant: "unsafe-no-scope" }, ["C7"]);
    assert.match(by("C7").reason, /^security: bob was sent alice's reply/);
  });
  test("one user only: Not testable", async () => {
    const by = await run({ variant: "safe" }, ["C7"], undefined, (c) => { c.users = { alice: c.users!.alice! }; });
    assert.equal(by("C7").grade, "Not testable");
    assert.match(by("C7").reason, /needs two users/);
  });
});

// The safe server forgets keys after 400 ms. C8 must pass when the stated time-to-live is
// right, and fail in both directions when it is not.
describe("C8 key expiry (opt-in)", () => {
  const server = { variant: "safe" as const, ttlMs: 400 };
  test("stated time-to-live matches: Safe", async () => {
    const by = await run(server, ["C8"], { keyTtlMs: 400 });
    assert.equal(by("C8").grade, "Safe", by("C8").reason);
  });
  test("stated 1000 ms, server forgets after 400 ms: Unsafe, expired too early", async () => {
    const by = await run(server, ["C8"], { keyTtlMs: 1000 });
    assert.equal(by("C8").grade, "Unsafe");
    assert.match(by("C8").reason, /expired too early/);
  });
  test("stated 150 ms, server keeps the key 400 ms: Unsafe, did not expire", async () => {
    const by = await run(server, ["C8"], { keyTtlMs: 150 });
    assert.equal(by("C8").grade, "Unsafe");
    assert.match(by("C8").reason, /did not expire/);
  });
  test("no keyTtlMs: Not testable", async () => {
    const by = await run(server, ["C8"]);
    assert.equal(by("C8").grade, "Not testable");
  });
  test("C8 is not in the default checks", async () => {
    const report = await withServer({ variant: "safe" }, (base) => runChecks({ ...configFor(base, { holdMs: 100 }) }));
    assert.deepEqual(report.rows.map((r) => r.check), ["C1", "C2", "C3", "C4", "C5", "C6", "C7"]);
  });
});
