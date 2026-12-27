// The Playwright fixture, run by Playwright itself against the reference server. Requests go
// through Playwright's APIRequestContext, including the fault proxy's dropped reply (C4).
import { ReferenceServer, type Variant } from "../../reference-server/server.js";
import { test, expect } from "../../src/playwright.js";
import type { Config } from "../../src/core/types.js";

const servers = new Map<Variant, ReferenceServer>();
test.beforeAll(async () => {
  for (const variant of ["safe", "unsafe-new-key", "unsafe-no-lock"] as Variant[]) {
    const s = new ReferenceServer({ variant, latencyMs: 100 });
    await s.start();
    servers.set(variant, s);
  }
});
test.afterAll(async () => {
  for (const s of servers.values()) await s.stop();
});

const configFor = (variant: Variant): Config => {
  const base = servers.get(variant)!.url;
  return {
    baseUrl: base,
    settleMs: 10,
    users: { alice: { headers: { Authorization: "Bearer alice" } }, bob: { headers: { Authorization: "Bearer bob" } } },
    counter: { url: `${base}/admin/payments?reference={runId}` },
    operations: [{ id: "createPayment", method: "POST", path: "/payments", body: { amount: 500, currency: "usd", reference: "{runId}" }, holdMs: 200 }],
  };
};

test.describe("safe", () => {
  test("check() passes C1-C7 and attaches the reports", async ({ idem }, testInfo) => {
    const report = await idem.check("createPayment", { config: configFor("safe") });
    expect(report.rows.map((r) => `${r.check} ${r.grade}`)).toEqual([
      "C1 Safe", "C2 Safe", "C3 Safe", "C4 Safe", "C5 Safe", "C6 Safe", "C7 Safe",
    ]);
    expect(testInfo.attachments.map((a) => a.name)).toEqual(["idempotency-check createPayment.md", "idempotency-check createPayment.json"]);
  });
});

test("with no config anywhere, the error says what is missing", async ({ idem }) => {
  await expect(idem.run("createPayment")).rejects.toThrow(/baseUrl must be an http/);
});

test.describe("nothing graded (decision 011)", () => {
  const broken = () => ({ ...configFor("safe"), counter: { url: `${servers.get("safe")!.url}/no-such-counter?r={runId}` } });
  test("check() fails a run in which nothing could be graded", async ({ idem }) => {
    await expect(idem.check("createPayment", { checks: ["C1"], config: broken() })).rejects.toThrow(/nothing was graded/);
  });
  test("allowUntestable accepts it; run() never throws for it", async ({ idem }) => {
    const report = await idem.check("createPayment", { checks: ["C1"], config: broken(), allowUntestable: true });
    expect(report.rows[0]!.grade).toBe("Not testable");
    expect((await idem.run("createPayment", { checks: ["C1"], config: broken() })).rows[0]!.grade).toBe("Not testable");
  });
});

test.describe("planted bugs", () => {
  test("unsafe-new-key: check() fails the test with the console report", async ({ idem }) => {
    const err = await idem.check("createPayment", { checks: ["C1", "C4"], config: configFor("unsafe-new-key") }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/idempotency-check: 2 Unsafe/);
    expect((err as Error).message).toMatch(/C4 Lost reply, then a retry\s+Unsafe/);
  });

  test("unsafe-no-lock: run() returns the grades without failing", async ({ idem }) => {
    const report = await idem.run("createPayment", { checks: ["C1", "C3", "C5"], config: configFor("unsafe-no-lock") });
    expect(report.rows.map((r) => `${r.check} ${r.grade}`)).toEqual(["C1 Safe", "C3 Unsafe", "C5 Unsafe"]);
  });

  test("an operation can be given inline instead of by id", async ({ idem }) => {
    const report = await idem.run(
      { id: "inlinePayment", method: "POST", path: "/payments", body: { amount: 700, currency: "eur", reference: "{runId}" } },
      { checks: ["C1"], config: configFor("unsafe-new-key") },
    );
    expect(report.rows[0]!.operation).toBe("inlinePayment");
    expect(report.rows[0]!.grade).toBe("Unsafe");
  });
});
