// The fault proxy (decision 004): it must let the server finish before it drops or holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { withProxy } from "../src/core/proxy.js";
import { count, payment, withServer } from "./helpers.js";

const post = (url: string, body: unknown, key = randomUUID()) =>
  fetch(`${url}/payments`, { method: "POST", headers: { authorization: "Bearer alice", "idempotency-key": key, "content-type": "application/json" }, body: JSON.stringify(body) });

test("drop: the server makes the payment, the client gets no reply, the proxy keeps the reply", () =>
  withServer({ variant: "safe", latencyMs: 30 }, async (base) => {
    const body = payment();
    await withProxy(base, { kind: "drop" }, async (p) => {
      await assert.rejects(post(p.url, body));
      const seen = await p.seen;
      assert.equal(seen.status, 201);
      assert.equal((seen.body as { reference: string }).reference, body.reference);
      assert.equal(await count(base, body.reference), 1, "the side effect happened before the drop");
    });
  }));

test("drop affects only the first request; later ones pass through", () =>
  withServer({ variant: "safe" }, async (base) => {
    await withProxy(base, { kind: "drop" }, async (p) => {
      await assert.rejects(post(p.url, payment()));
      const r = await post(p.url, payment());
      assert.equal(r.status, 201);
      assert.equal(r.headers.get("content-type"), "application/json");
    });
  }));

test("hold: the reply arrives after the hold, unchanged", () =>
  withServer({ variant: "safe" }, async (base) => {
    const body = payment();
    await withProxy(base, { kind: "hold", ms: 150 }, async (p) => {
      const started = Date.now();
      const r = await post(p.url, body);
      assert.ok(Date.now() - started >= 140, "held for about 150 ms");
      assert.equal(r.status, 201);
      assert.deepEqual(await r.json(), await p.seen.then((s) => s.body));
    });
  }));

test("the upstream's base path is kept", async () => {
  const { createServer } = await import("node:http");
  const srv = createServer((req, res) => res.end(req.url));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  try {
    await withProxy(`http://127.0.0.1:${port}/api/v1`, { kind: "hold", ms: 0 }, async (p) => {
      const r = await fetch(`${p.url}/payments?x=1`, { method: "POST" });
      assert.equal(await r.text(), "/api/v1/payments?x=1");
    });
  } finally {
    srv.closeAllConnections();
    await new Promise<void>((r) => srv.close(() => r()));
  }
});
