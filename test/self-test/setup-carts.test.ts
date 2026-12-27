// Setup hook self-test (decision 009). The reference server runs in cart mode, shaped like
// Spree's Store API: each case must first create a cart, and payments go to
// /carts/{cartId}/payments with the cart's token. A declarative setup creates the cart; every
// check must give the same grade as without carts. C7 gets one cart per user.
// IDEM_REPEAT=20 runs every variant 20 times (C3-C5 depend on timing).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { runChecks } from "../../src/core/run.js";
import type { CheckId, Grade } from "../../src/core/types.js";
import { VARIANTS, type Variant } from "../../reference-server/server.js";
import { cartConfig, withServer } from "../helpers.js";

const REPEAT = Math.max(1, Number(process.env.IDEM_REPEAT ?? 1));
const CHECKS = ["C1", "C2", "C3", "C4", "C5", "C6", "C7"] as const;
type C = (typeof CHECKS)[number];
// The same grades as test/self-test/c1-c2, c3-c5 and c6-c8 give without carts.
const EXPECTED: Record<Variant, Record<C, Grade>> = {
  safe: { C1: "Safe", C2: "Safe", C3: "Safe", C4: "Safe", C5: "Safe", C6: "Safe", C7: "Safe" },
  keyed: { C1: "Safe only with a key", C2: "Safe", C3: "Safe", C4: "Safe only with a key", C5: "Safe", C6: "Safe only with a key", C7: "Safe" },
  "unsafe-new-key": { C1: "Unsafe", C2: "Unsafe", C3: "Unsafe", C4: "Unsafe", C5: "Unsafe", C6: "Safe only with a key", C7: "Safe" },
  "unsafe-no-lock": { C1: "Safe", C2: "Safe", C3: "Unsafe", C4: "Safe", C5: "Unsafe", C6: "Safe", C7: "Safe" },
  "unsafe-no-scope": { C1: "Safe", C2: "Safe", C3: "Safe", C4: "Safe", C5: "Safe", C6: "Safe", C7: "Unsafe" },
  "unsafe-wrong-replay": { C1: "Unsafe", C2: "Safe", C3: "Safe", C4: "Unsafe", C5: "Safe", C6: "Safe", C7: "Safe" },
  "unsafe-no-fingerprint": { C1: "Safe", C2: "Allowed by the draft but risky", C3: "Safe", C4: "Safe", C5: "Safe", C6: "Safe", C7: "Safe" },
};

describe(`C1-C7 through a setup hook, on every variant in cart mode (x${REPEAT})`, () => {
  for (const variant of VARIANTS) {
    test(variant, () =>
      withServer({ variant, carts: true, latencyMs: 100 }, async (base) => {
        for (let i = 1; i <= REPEAT; i++) {
          const report = await runChecks(cartConfig(base), { checks: [...CHECKS] });
          for (const c of CHECKS) {
            const row = report.rows.find((r) => r.check === c)!;
            assert.equal(row.grade, EXPECTED[variant][c], `run ${i} of ${REPEAT}, ${c}: ${row.reason}`);
          }
        }
      }));
  }
});

describe("what the setup hook does in cart mode", () => {
  test("every case gets its own cart, and C7 one cart per user", () =>
    withServer({ variant: "safe", carts: true }, async (base, server) => {
      await runChecks(cartConfig(base), { checks: ["C1", "C7"] as CheckId[] });
      const carts = new Map<string, Set<string>>();
      for (const p of server.allPayments()) carts.set(p.cart!, (carts.get(p.cart!) ?? new Set()).add(p.user));
      // C1: one cart with a key (one payment), one without (refused: no payment). C7: alice's cart and bob's cart.
      assert.equal(carts.size, 3);
      assert.ok([...carts.values()].every((users) => users.size === 1), "no cart has two users' payments");
    }));

  test("C8 key expiry works through the setup hook", () =>
    withServer({ variant: "safe", carts: true, ttlMs: 400 }, async (base) => {
      const report = await runChecks(cartConfig(base, { keyTtlMs: 400 }), { checks: ["C8"] });
      assert.equal(report.rows[0]!.grade, "Safe", report.rows[0]!.reason);
    }));

  test("a setup that fails makes every check Not testable, with the reason", () =>
    withServer({ variant: "safe", carts: true }, async (base) => {
      const config = cartConfig(base);
      config.setup = { path: "/no-such-endpoint", extract: { cartId: "id", cartToken: "token" } };
      const report = await runChecks(config, { checks: ["C1", "C3", "C4"] });
      for (const r of report.rows) {
        assert.equal(r.grade, "Not testable");
        assert.match(r.reason, /setup failed.*POST \/no-such-endpoint answered 404/);
      }
    }));

  test("a value missing from the setup reply makes the check Not testable", () =>
    withServer({ variant: "safe", carts: true }, async (base) => {
      const config = cartConfig(base);
      config.setup = { path: "/carts", extract: { cartId: "id", cartToken: "data.token" } };
      const report = await runChecks(config, { checks: ["C1"] });
      assert.equal(report.rows[0]!.grade, "Not testable");
      assert.match(report.rows[0]!.reason, /has no "data\.token" for \{cartToken\}/);
    }));
});
