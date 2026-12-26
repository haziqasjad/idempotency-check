// Proves each reference server variant behaves as designed: "safe" follows the rules, and each
// unsafe variant breaks exactly the rule it is meant to. Expected codes come from
// draft-ietf-httpapi-idempotency-key-header-09 (cited as "draft 2.x") and Spree's Store API
// idempotency docs (https://spreecommerce.org/docs/api-reference/store-api/idempotency).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { VARIANTS, PLANTED, type Variant } from "../reference-server/server.js";
import { post, count, payment, withServer, sleep } from "./helpers.js";

describe("safe", () => {
  const v = { variant: "safe" as const };

  test("same key and body: one payment, the retry gets the first answer (draft 2.6, Spree Idempotent-Replayed)", () =>
    withServer(v, async (base) => {
      const key = randomUUID();
      const body = payment();
      const a = await post(base, { key, body });
      const b = await post(base, { key, body });
      assert.equal(a.status, 201);
      assert.equal(b.status, 201);
      assert.deepEqual(b.body, a.body);
      assert.equal(b.headers.get("idempotent-replayed"), "true");
      assert.equal(a.headers.get("idempotent-replayed"), null);
      assert.equal(await count(base, body.reference), 1);
    }));

  test("same key, different body: 422, no second payment (draft 2.7, Spree idempotency_key_reused)", () =>
    withServer(v, async (base) => {
      const key = randomUUID();
      const body = payment();
      await post(base, { key, body });
      const b = await post(base, { key, body: { ...body, amount: 600 } });
      assert.equal(b.status, 422);
      assert.equal(b.body.code, "idempotency_key_reused");
      assert.equal(await count(base, body.reference), 1);
    }));

  test("no key: 400 and no payment (draft 2.7, missing key)", () =>
    withServer(v, async (base) => {
      const body = payment();
      const r = await post(base, { body });
      assert.equal(r.status, 400);
      assert.equal(r.headers.get("content-type"), "application/problem+json");
      assert.equal(await count(base, body.reference), 0);
    }));

  test("parallel requests with one key: one payment, the rest get 409 with Retry-After (draft 2.6/2.7, Spree)", () =>
    withServer({ ...v, latencyMs: 80 }, async (base) => {
      const key = randomUUID();
      const body = payment();
      const rs = await Promise.all(Array.from({ length: 5 }, () => post(base, { key, body })));
      assert.equal(await count(base, body.reference), 1);
      assert.equal(rs.filter((r) => r.status === 201).length, 1);
      const conflicts = rs.filter((r) => r.status === 409);
      assert.equal(conflicts.length, 4);
      for (const c of conflicts) {
        assert.equal(c.body.code, "idempotency_key_in_progress");
        assert.equal(c.headers.get("retry-after"), "1");
      }
    }));

  test("a retry that overlaps a slow first request gets 409, then the replay once it finishes", () =>
    withServer({ ...v, latencyMs: 150 }, async (base) => {
      const key = randomUUID();
      const body = payment();
      const first = post(base, { key, body });
      await sleep(30);
      const overlap = await post(base, { key, body });
      assert.equal(overlap.status, 409);
      const a = await first;
      const later = await post(base, { key, body });
      assert.deepEqual(later.body, a.body);
      assert.equal(await count(base, body.reference), 1);
    }));

  test("the same key from two users makes two separate payments (draft 5, Spree: keys scoped per caller)", () =>
    withServer(v, async (base) => {
      const key = randomUUID();
      const body = payment();
      const a = await post(base, { user: "alice", key, body });
      const b = await post(base, { user: "bob", key, body });
      assert.equal(b.status, 201);
      assert.notEqual(b.body.id, a.body.id);
      assert.equal(b.body.user, "bob");
      assert.equal(await count(base, body.reference), 2);
    }));

  test("a key can be used again after it expires, and not before (draft 2.3)", () =>
    withServer({ ...v, ttlMs: 100 }, async (base) => {
      const key = randomUUID();
      const body = payment();
      await post(base, { key, body });
      await post(base, { key, body });
      assert.equal(await count(base, body.reference), 1, "replayed before expiry");
      await sleep(150);
      const r = await post(base, { key, body });
      assert.equal(r.headers.get("idempotent-replayed"), null);
      assert.equal(await count(base, body.reference), 2, "new payment after expiry");
    }));

  test("no bearer token: 401", () =>
    withServer(v, async (base) => {
      const r = await post(base, { user: null, key: randomUUID(), body: payment() });
      assert.equal(r.status, 401);
    }));

  test("a failed request is replayed as the same failure, and makes no payment", () =>
    withServer(v, async (base) => {
      const key = randomUUID();
      const body = { ...payment(), amount: -1 };
      const a = await post(base, { key, body });
      const b = await post(base, { key, body });
      assert.equal(a.status, 400);
      assert.deepEqual(b.body, a.body);
      assert.equal(await count(base, body.reference), 0);
    }));

  test("the key can travel in a body field instead (payment_id, as in Hyperswitch)", () =>
    withServer({ ...v, keyIn: "body" }, async (base) => {
      const body = { ...payment(), payment_id: randomUUID() };
      const a = await post(base, { body });
      const b = await post(base, { body });
      assert.equal(a.status, 201);
      assert.deepEqual(b.body, a.body);
      const c = await post(base, { body: { ...body, amount: 900 } });
      assert.equal(c.status, 422);
      const missing = await post(base, { body: payment() });
      assert.equal(missing.status, 400);
      assert.equal(await count(base, body.reference), 1);
    }));
});

describe("keyed (key optional)", () => {
  test("no key: every request is a new payment", () =>
    withServer({ variant: "keyed" }, async (base) => {
      const body = payment();
      await post(base, { body });
      await post(base, { body });
      assert.equal(await count(base, body.reference), 2);
    }));

  test("with a key: replayed like safe", () =>
    withServer({ variant: "keyed" }, async (base) => {
      const key = randomUUID();
      const body = payment();
      const a = await post(base, { key, body });
      const b = await post(base, { key, body });
      assert.deepEqual(b.body, a.body);
      assert.equal(await count(base, body.reference), 1);
    }));
});

describe("planted bugs", () => {
  test("unsafe-new-key: the same key and body make two payments", () =>
    withServer({ variant: "unsafe-new-key" }, async (base) => {
      const key = randomUUID();
      const body = payment();
      const a = await post(base, { key, body });
      const b = await post(base, { key, body });
      assert.notEqual(b.body.id, a.body.id);
      const c = await post(base, { key, body: { ...body, amount: 600 } });
      assert.equal(c.status, 201, "a different body is not refused either");
      assert.equal(await count(base, body.reference), 3);
    }));

  test("unsafe-no-lock: sequential retries are fine, parallel ones all go through", () =>
    withServer({ variant: "unsafe-no-lock", latencyMs: 80 }, async (base) => {
      const seqKey = randomUUID();
      const seq = payment();
      await post(base, { key: seqKey, body: seq });
      await post(base, { key: seqKey, body: seq });
      assert.equal(await count(base, seq.reference), 1, "sequential replay works");

      const key = randomUUID();
      const body = payment();
      const rs = await Promise.all(Array.from({ length: 5 }, () => post(base, { key, body })));
      assert.equal(await count(base, body.reference), 5);
      assert.ok(rs.every((r) => r.status === 201), "no 409 for any of them");
    }));

  test("unsafe-no-scope: a second user with the same key is sent the first user's payment", () =>
    withServer({ variant: "unsafe-no-scope" }, async (base) => {
      const key = randomUUID();
      const body = payment();
      const a = await post(base, { user: "alice", key, body });
      const b = await post(base, { user: "bob", key, body });
      assert.equal(b.body.id, a.body.id);
      assert.equal(b.body.user, "alice", "bob sees alice's payment");
      assert.equal(await count(base, body.reference), 1, "bob's payment was never made");
    }));

  test("unsafe-wrong-replay: one payment, but the retry answers with a different id", () =>
    withServer({ variant: "unsafe-wrong-replay" }, async (base) => {
      const key = randomUUID();
      const body = payment();
      const a = await post(base, { key, body });
      const b = await post(base, { key, body });
      assert.notEqual(b.body.id, a.body.id);
      assert.equal(await count(base, body.reference), 1);
    }));

  test("unsafe-no-fingerprint: a different body with the same key gets the first answer, not 422", () =>
    withServer({ variant: "unsafe-no-fingerprint" }, async (base) => {
      const key = randomUUID();
      const body = payment();
      const a = await post(base, { key, body });
      const b = await post(base, { key, body: { ...body, amount: 600 } });
      assert.equal(b.status, 201);
      assert.equal(b.body.amount, 500, "the caller asked for 600 and was told 500 went through");
      assert.deepEqual(b.body, a.body);
      assert.equal(await count(base, body.reference), 1);
    }));
});

// Every unsafe variant behaves like safe apart from its planted bug. These rows are the
// rules each variant still keeps.
describe("unsafe variants keep the rules they do not break", () => {
  const keepsReplay: Variant[] = ["unsafe-no-lock", "unsafe-no-scope", "unsafe-no-fingerprint"];
  for (const variant of keepsReplay) {
    test(`${variant}: sequential replay still works`, () =>
      withServer({ variant }, async (base) => {
        const key = randomUUID();
        const body = payment();
        const a = await post(base, { key, body });
        const b = await post(base, { key, body });
        assert.deepEqual(b.body, a.body);
        assert.equal(await count(base, body.reference), 1);
      }));
  }
  const keeps422: Variant[] = ["unsafe-no-lock", "unsafe-no-scope", "unsafe-wrong-replay"];
  for (const variant of keeps422) {
    test(`${variant}: a different body is still refused with 422`, () =>
      withServer({ variant }, async (base) => {
        const key = randomUUID();
        const body = payment();
        await post(base, { key, body });
        const b = await post(base, { key, body: { ...body, amount: 600 } });
        assert.equal(b.status, 422);
      }));
  }
  const keepsLock: Variant[] = ["unsafe-no-scope", "unsafe-wrong-replay", "unsafe-no-fingerprint"];
  for (const variant of keepsLock) {
    test(`${variant}: parallel requests still make one payment`, () =>
      withServer({ variant, latencyMs: 60 }, async (base) => {
        const key = randomUUID();
        const body = payment();
        await Promise.all(Array.from({ length: 4 }, () => post(base, { key, body })));
        assert.equal(await count(base, body.reference), 1);
      }));
  }
  const requireKey: Variant[] = ["unsafe-no-lock", "unsafe-no-scope", "unsafe-wrong-replay", "unsafe-no-fingerprint"];
  for (const variant of requireKey) {
    test(`${variant}: a request without a key is still refused with 400`, () =>
      withServer({ variant }, async (base) => {
        const r = await post(base, { body: payment() });
        assert.equal(r.status, 400);
      }));
  }
});

test("every variant documents its planted bug", () => {
  for (const v of VARIANTS) assert.ok(PLANTED[v].bug.length > 0, v);
});
