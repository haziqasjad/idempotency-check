// M6 self-test: W1-W4 against every reference webhook handler variant. The handler takes 150 ms
// per event and the sender gives up after 50 ms, so W4's retry overlaps the first delivery.
// IDEM_REPEAT=20 runs every variant 20 times (W4 depends on timing).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { runChecks } from "../../src/core/run.js";
import type { CheckId, Config, Grade, WebhookConfig } from "../../src/core/types.js";
import { WebhookHandler, WEBHOOK_VARIANTS, type WebhookHandlerOptions, type WebhookVariant } from "../../reference-server/webhook-handler.js";

const REPEAT = Math.max(1, Number(process.env.IDEM_REPEAT ?? 1));
type W = "W1" | "W2" | "W3" | "W4";
const EXPECTED: Record<WebhookVariant, Record<W, Grade>> = {
  safe: { W1: "Safe", W2: "Safe", W3: "Safe", W4: "Safe" },
  "unsafe-no-dedupe": { W1: "Unsafe", W2: "Safe", W3: "Safe", W4: "Unsafe" },
  "unsafe-late-dedupe": { W1: "Safe", W2: "Safe", W3: "Safe", W4: "Unsafe" },
  "unsafe-no-verify": { W1: "Safe", W2: "Safe", W3: "Unsafe", W4: "Safe" },
  "unsafe-stale-ok": { W1: "Safe", W2: "Safe", W3: "Unsafe", W4: "Safe" },
  "unsafe-order": { W1: "Safe", W2: "Unsafe", W3: "Safe", W4: "Safe" },
};

const succeeded = { id: "{eventId}", type: "payment_intent.succeeded", data: { object: { id: "pi_{runId}", amount: 500, metadata: { reference: "{runId}" } } } };
const refunded = { id: "{eventId}", type: "charge.refunded", data: { object: { id: "ch_{runId}", payment_intent: "pi_{runId}", metadata: { reference: "{runId}" } } } };

function webhookConfig(base: string, extra: Partial<WebhookConfig> = {}): Config {
  return {
    baseUrl: base,
    settleMs: 10,
    counter: { url: `${base}/admin/orders?reference={runId}`, path: "count" },
    webhooks: [{
      id: "stripeWebhook", url: "/webhooks", secret: "whsec_test_reference", event: succeeded, deliveryTimeoutMs: 50,
      outOfOrder: { events: [succeeded, refunded], state: { url: `${base}/admin/orders?reference={runId}`, path: "state" }, expected: "refunded" },
      ...extra,
    }],
  };
}

async function grades(opts: WebhookHandlerOptions, extra?: Partial<WebhookConfig>) {
  const h = new WebhookHandler({ latencyMs: 150, ...opts });
  const base = await h.start();
  try {
    const report = await runChecks(webhookConfig(base, extra), { checks: ["W1", "W2", "W3", "W4"] });
    return (c: CheckId) => report.rows.find((r) => r.check === c)!;
  } finally {
    await h.stop();
  }
}

describe(`W1-W4 on every handler variant (x${REPEAT})`, () => {
  for (const variant of WEBHOOK_VARIANTS) {
    const want = EXPECTED[variant];
    test(`${variant}: W1 ${want.W1}, W2 ${want.W2}, W3 ${want.W3}, W4 ${want.W4}`, async () => {
      for (let i = 1; i <= REPEAT; i++) {
        const by = await grades({ variant });
        for (const c of ["W1", "W2", "W3", "W4"] as const) assert.equal(by(c).grade, want[c], `run ${i} of ${REPEAT}, ${c}: ${by(c).reason}`);
      }
    });
  }
});

describe("what the report says", () => {
  test("safe: W2 says the handler asked for a retry, W3 lists the four bad deliveries", async () => {
    const by = await grades({ variant: "safe" });
    assert.match(by("W2").reason, /asked for 1 retry/);
    assert.match(by("W3").reason, /refused all 4 badly signed deliveries/);
  });
  test("unsafe-stale-ok: W3 names the old timestamp case only", async () => {
    const by = await grades({ variant: "unsafe-stale-ok" });
    assert.match(by("W3").reason, /^old timestamp: handled anyway/);
    assert.doesNotMatch(by("W3").reason, /wrong secret/);
  });
  test("unsafe-order: W2 shows the wrong final state", async () => {
    const by = await grades({ variant: "unsafe-order" });
    assert.match(by("W2").reason, /final state "paid".*expected "refunded"/);
  });
  test("a wrong secret in the config makes W1 Not testable, not Safe", async () => {
    const by = await grades({ variant: "safe" }, { secret: "whsec_not_the_real_one" });
    assert.equal(by("W1").grade, "Not testable");
    assert.match(by("W1").reason, /refused a correctly signed event with 400/);
  });
  test("W2 without outOfOrder is Not testable", async () => {
    const by = await grades({ variant: "safe" }, { outOfOrder: undefined });
    assert.equal(by("W2").grade, "Not testable");
  });
});

// A handler with another provider's scheme (GitHub style: X-Hub-Signature-256: sha256=<hex HMAC
// of the body>), checked with a custom signer. Its signatures have no timestamp, so W3 skips the
// old-timestamp case.
test("custom signer hook", async () => {
  const secret = "custom_secret";
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ count: counts.get(url.searchParams.get("ref") ?? "") ?? 0 }));
      }
      const want = Buffer.from(`sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`);
      const got = Buffer.from(String(req.headers["x-hub-signature-256"] ?? ""));
      if (got.length !== want.length || !timingSafeEqual(got, want)) return res.writeHead(401).end();
      const ev = JSON.parse(raw) as { id: string; ref: string };
      if (!seen.has(ev.id)) {
        seen.add(ev.id);
        counts.set(ev.ref, (counts.get(ev.ref) ?? 0) + 1);
      }
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const report = await runChecks({
      baseUrl: base,
      settleMs: 10,
      counter: { url: `${base}/count?ref={runId}` },
      webhooks: [{
        id: "githubStyle", url: `${base}/hook`, secret, event: { id: "{eventId}", ref: "{runId}" },
        signer: ({ payload, secret: s }) => ({ "X-Hub-Signature-256": `sha256=${createHmac("sha256", s).update(payload).digest("hex")}` }),
      }],
    }, { checks: ["W1", "W3", "W4"] });
    for (const r of report.rows) assert.equal(r.grade, "Safe", `${r.check}: ${r.reason}`);
    assert.match(report.rows.find((r) => r.check === "W3")!.reason, /refused all 3 badly signed deliveries/);
  } finally {
    srv.closeAllConnections();
    await new Promise<void>((r) => srv.close(() => r()));
  }
});
