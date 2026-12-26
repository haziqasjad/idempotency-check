// Proves each reference webhook handler variant behaves as designed: safe follows the rules,
// and each unsafe variant breaks only its own rule. Signatures follow Stripe's documented scheme.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { WebhookHandler, WEBHOOK_VARIANTS, WEBHOOK_PLANTED, type WebhookHandlerOptions } from "../reference-server/webhook-handler.js";
import { stripeSigner } from "../src/webhooks/signers.js";

const SECRET = "whsec_test_reference";
const succeeded = (ref: string, id = `evt_${randomUUID()}`) => ({ id, type: "payment_intent.succeeded", data: { object: { id: `pi_${ref}`, metadata: { reference: ref } } } });
const refunded = (ref: string, id = `evt_${randomUUID()}`) => ({ id, type: "charge.refunded", data: { object: { id: `ch_${ref}`, payment_intent: `pi_${ref}`, metadata: { reference: ref } } } });

async function deliver(base: string, event: unknown, opts: { secret?: string; ts?: number; sign?: boolean; body?: string } = {}) {
  const payload = JSON.stringify(event);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.sign !== false) Object.assign(headers, stripeSigner({ payload, secret: opts.secret ?? SECRET, timestamp: opts.ts ?? Math.floor(Date.now() / 1000) }));
  const r = await fetch(`${base}/webhooks`, { method: "POST", headers, body: opts.body ?? payload });
  return r.status;
}
async function order(base: string, ref: string) {
  return (await (await fetch(`${base}/admin/orders?reference=${ref}`)).json()) as { count: number; state: string | null };
}
async function withHandler<T>(opts: WebhookHandlerOptions, fn: (base: string) => Promise<T>) {
  const h = new WebhookHandler(opts);
  const base = await h.start();
  try { return await fn(base); } finally { await h.stop(); }
}

describe("safe", () => {
  test("a redelivered event fulfils once", () => withHandler({}, async (base) => {
    const ev = succeeded("r1");
    assert.equal(await deliver(base, ev), 200);
    assert.equal(await deliver(base, ev), 200);
    assert.deepEqual(await order(base, "r1"), { count: 1, state: "paid" });
  }));
  test("bad signatures are refused with 400: missing, wrong secret, changed body, old timestamp", () => withHandler({}, async (base) => {
    assert.equal(await deliver(base, succeeded("a"), { sign: false }), 400);
    assert.equal(await deliver(base, succeeded("b"), { secret: "whsec_wrong" }), 400);
    assert.equal(await deliver(base, succeeded("c"), { body: JSON.stringify({ ...succeeded("c"), tampered: true }) }), 400);
    assert.equal(await deliver(base, succeeded("d"), { ts: Math.floor(Date.now() / 1000) - 3600 }), 400);
    for (const r of ["a", "b", "c", "d"]) assert.equal((await order(base, r)).count, 0);
  }));
  test("a refund before its order asks for a retry (409), and the retry ends refunded", () => withHandler({}, async (base) => {
    const rf = refunded("r2");
    assert.equal(await deliver(base, rf), 409);
    assert.equal(await deliver(base, succeeded("r2")), 200);
    assert.equal(await deliver(base, rf), 200);
    assert.deepEqual(await order(base, "r2"), { count: 1, state: "refunded" });
  }));
  test("a retry while the first delivery is still being handled does not fulfil again", () => withHandler({ latencyMs: 150 }, async (base) => {
    const ev = succeeded("r3");
    const first = deliver(base, ev);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(await deliver(base, ev), 200);
    await first;
    assert.equal((await order(base, "r3")).count, 1);
  }));
});

describe("planted bugs", () => {
  test("unsafe-no-dedupe: a redelivered event fulfils twice", () => withHandler({ variant: "unsafe-no-dedupe" }, async (base) => {
    const ev = succeeded("n1");
    await deliver(base, ev);
    await deliver(base, ev);
    assert.equal((await order(base, "n1")).count, 2);
  }));
  test("unsafe-late-dedupe: sequential redelivery is fine, an overlapping retry fulfils twice", () => withHandler({ variant: "unsafe-late-dedupe", latencyMs: 150 }, async (base) => {
    const seq = succeeded("l1");
    await deliver(base, seq);
    await deliver(base, seq);
    assert.equal((await order(base, "l1")).count, 1);
    const ev = succeeded("l2");
    const first = deliver(base, ev);
    await new Promise((r) => setTimeout(r, 30));
    await deliver(base, ev);
    await first;
    assert.equal((await order(base, "l2")).count, 2);
  }));
  test("unsafe-no-verify: an unsigned event is handled", () => withHandler({ variant: "unsafe-no-verify" }, async (base) => {
    assert.equal(await deliver(base, succeeded("v1"), { sign: false }), 200);
    assert.equal((await order(base, "v1")).count, 1);
  }));
  test("unsafe-stale-ok: an old but correctly signed event is handled; a wrong secret is still refused", () => withHandler({ variant: "unsafe-stale-ok" }, async (base) => {
    assert.equal(await deliver(base, succeeded("s1"), { ts: Math.floor(Date.now() / 1000) - 3600 }), 200);
    assert.equal(await deliver(base, succeeded("s2"), { secret: "whsec_wrong" }), 400);
    assert.equal((await order(base, "s1")).count, 1);
  }));
  test("unsafe-order: a refund before its order ends as paid", () => withHandler({ variant: "unsafe-order" }, async (base) => {
    assert.equal(await deliver(base, refunded("o1")), 200);
    assert.equal(await deliver(base, succeeded("o1")), 200);
    assert.deepEqual(await order(base, "o1"), { count: 1, state: "paid" });
  }));
});

test("every webhook variant documents its planted bug", () => {
  for (const v of WEBHOOK_VARIANTS) assert.ok(WEBHOOK_PLANTED[v].bug.length > 0, v);
});
