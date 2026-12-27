// The setup hook (decision 009): function form, per-case and per-user calls, values in the
// counter, cart mode in the reference server, and config validation.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runChecks } from "../src/core/run.js";
import { validateConfig } from "../src/core/config.js";
import type { SetupContext } from "../src/core/types.js";
import { cartConfig, withServer } from "./helpers.js";

describe("function setup", () => {
  test("runs once per case and per user, with the user's auth headers and the tool's transport", () =>
    withServer({ variant: "unsafe-no-scope", carts: true }, async (base) => {
      const calls: { user?: string; runId: string; auth?: string }[] = [];
      const config = cartConfig(base);
      config.setup = async (ctx: SetupContext) => {
        calls.push({ user: ctx.user, runId: ctx.runId, auth: ctx.userHeaders.Authorization });
        const r = await ctx.send({ method: "POST", path: "/carts", body: {} });
        const body = r.body as { id: string; token: string };
        return { cartId: body.id, cartToken: body.token };
      };
      const report = await runChecks(config, { checks: ["C1", "C7"] });
      // C1: two cases (with and without a key), alice only. C7: one case, alice and bob.
      assert.equal(calls.length, 4);
      assert.equal(new Set(calls.map((c) => `${c.runId}/${c.user}`)).size, 4, "never twice for the same case and user");
      assert.deepEqual(calls.map((c) => c.user), ["alice", "alice", "alice", "bob"]);
      assert.equal(calls[3]!.auth, "Bearer bob");
      assert.equal(report.rows.find((r) => r.check === "C7")!.grade, "Unsafe", "the planted bug is still caught");
    }));

  test("a function that throws: Not testable, with its message", () =>
    withServer({ variant: "safe", carts: true }, async (base) => {
      const config = cartConfig(base);
      config.setup = () => { throw new Error("login refused"); };
      const report = await runChecks(config, { checks: ["C1"] });
      assert.equal(report.rows[0]!.grade, "Not testable");
      assert.match(report.rows[0]!.reason, /setup failed with a key: setup function threw: login refused/);
    }));

  test("a count function gets the setup values as ctx.vars", () =>
    withServer({ variant: "unsafe-new-key", carts: true }, async (base, server) => {
      const seen: string[] = [];
      const config = cartConfig(base);
      config.counter = { count: ({ vars }) => { seen.push(vars.cartId!); return server.allPayments().filter((p) => p.cart === vars.cartId).length; } };
      const report = await runChecks(config, { checks: ["C1"] });
      assert.equal(report.rows[0]!.grade, "Unsafe");
      assert.ok(seen.length > 0 && seen.every((id) => id.startsWith("cart_")));
    }));
});

describe("reference server cart mode", () => {
  const post = (url: string, headers: Record<string, string>, body: unknown = {}) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  test("payments need the cart's token; keys are scoped to the cart, as in Spree", () =>
    withServer({ variant: "safe", carts: true }, async (base) => {
      const cart = async () => (await (await post(`${base}/carts`, { authorization: "Bearer alice" })).json()) as { id: string; token: string };
      const a = await cart(), b = await cart();
      const pay = (c: { id: string }, token: string, key: string) =>
        post(`${base}/carts/${c.id}/payments`, { authorization: "Bearer alice", "x-cart-token": token, "idempotency-key": key }, { amount: 5, currency: "usd" });
      assert.equal((await pay(a, "wrong", randomUUID())).status, 403);
      assert.equal((await post(`${base}/payments`, { authorization: "Bearer alice" })).status, 404, "no flat /payments in cart mode");
      const key = randomUUID();
      const r1 = await pay(a, a.token, key), r2 = await pay(b, b.token, key);
      assert.equal(r1.status, 201);
      assert.equal(r2.status, 201);
      assert.equal(r2.headers.get("idempotent-replayed"), null, "the same key on another cart is a new request");
      const count = async (c: { id: string }) => ((await (await fetch(`${base}/admin/payments?cart=${c.id}`)).json()) as { count: number }).count;
      assert.deepEqual([await count(a), await count(b)], [1, 1]);
    }));
});

describe("validation", () => {
  const base = cartConfig("http://127.0.0.1:1");
  test("the cart config is valid", () => assert.deepEqual(validateConfig(base), []));
  test("a placeholder nobody provides is reported", () => {
    const errs = validateConfig({ ...base, operations: [{ ...base.operations![0]!, headers: { "X-Cart-Token": "{cartTok}" } }] });
    assert.ok(errs.some((e) => /headers uses \{cartTok\}, but the setup hook does not extract it/.test(e)), errs.join(" | "));
  });
  test("a placeholder with no setup hook is reported", () => {
    const { setup: _s, ...noSetup } = base;
    const errs = validateConfig(noSetup);
    assert.ok(errs.some((e) => /path uses \{cartId\}, but there is no setup hook/.test(e)), errs.join(" | "));
    assert.ok(errs.some((e) => /no \{runId\} placeholder.*and no setup hook/.test(e)), errs.join(" | "));
  });
  test("a broken declarative setup is reported", () => {
    const errs = validateConfig({ ...base, setup: { path: "", extract: { runId: "id", "bad name": "x" } } as never });
    for (const want of [/setup\.path is required/, /runId is set by the tool/, /"bad name" is not a valid value name/]) {
      assert.ok(errs.some((e) => want.test(e)), `missing ${want}: ${errs.join(" | ")}`);
    }
  });
  test("a function setup is not second-guessed", () => {
    assert.deepEqual(validateConfig({ ...base, setup: () => ({}) }), []);
  });
});
