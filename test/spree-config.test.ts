// The Spree example config (examples/spree) is checked for shape here, with no Spree and no
// network. Running it against a local Spree is a manual step (docs/targets/spree.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateConfig } from "../src/core/config.js";
import config from "../examples/spree/idempotency.config.ts";
import { dbCount } from "../examples/spree/spree.ts";

test("the Spree config is valid and covers the four calls", () => {
  assert.deepEqual(validateConfig(config), []);
  assert.deepEqual(config.operations!.map((o) => `${o.method} ${o.path}`), [
    "POST /carts", "POST /carts/{cartId}/items", "POST /carts/{cartId}/payments", "POST /carts/{cartId}/complete",
  ]);
  for (const o of config.operations!) {
    assert.equal(typeof o.setup, "function", `${o.id} signs up a customer first`);
    assert.equal(o.headers!.Authorization, "Bearer {customerToken}", `${o.id} runs signed in`);
  }
  assert.equal(Object.keys(config.users!).length, 2, "two customers, so C7 runs");
});

test("without SPREE_DIR there is no database cross-check", { skip: !!process.env.SPREE_DIR }, () => {
  for (const o of config.operations!) assert.equal(o.crossCheck, undefined);
});

test("the database counters refuse values that are not plain tokens or test emails", async () => {
  await assert.rejects(dbCount.carts.count({ runId: "r", operation: "o", vars: { customerEmail: "x'; drop table spree_carts; --" } }), /refusing/);
  await assert.rejects(dbCount.items.count({ runId: "r", operation: "o", vars: { cartToken: "abc' or '1'='1" } }), /refusing/);
});
