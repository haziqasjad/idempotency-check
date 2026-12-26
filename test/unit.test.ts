// Unit tests with no network: grading, duplicates, reply comparison, templates, keys, spec.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { grade } from "../src/core/grade.js";
import { duplicatesFromLedger, duplicatesFromCount, noDuplicates } from "../src/core/duplicates.js";
import { compareReplies } from "../src/core/compare.js";
import { fill, getPath, setPath, deletePath } from "../src/core/template.js";
import { applyKey } from "../src/core/key.js";
import { listOperations, loadSpec } from "../src/core/spec.js";
import { formatConsole } from "../src/core/report/console.js";
import type { Observation } from "../src/core/types.js";
import type { Reply } from "../src/core/request.js";

const obs = (o: Partial<Observation>): Observation => ({
  check: "C1", operation: "op", keyed: true, runId: "r", requests: [], intended: 1, failed: false, dup: noDuplicates(), notes: [], ...o,
});

describe("grade (ported from exactly-once)", () => {
  test("no failures: Safe", () => {
    assert.equal(grade([obs({ keyed: true }), obs({ keyed: false })])[0]!.grade, "Safe");
  });
  test("fails only without a key: Safe only with a key", () => {
    const r = grade([obs({ keyed: true }), obs({ keyed: false, failed: true, notes: ["2 side effects"] })])[0]!;
    assert.equal(r.grade, "Safe only with a key");
    assert.match(r.reason, /without a key: 2 side effects/);
  });
  test("fails with a key: Unsafe", () => {
    assert.equal(grade([obs({ keyed: true, failed: true }), obs({ keyed: false })])[0]!.grade, "Unsafe");
  });
  test("a check with only keyless cases that fails is Unsafe, not Safe only with a key", () => {
    assert.equal(grade([obs({ keyed: false, failed: true })])[0]!.grade, "Unsafe");
  });
  test("a risky case with no failure: the warning grade, or Unsafe with strict (decision 007)", () => {
    const risky = [obs({ check: "C2", risky: "replayed the first answer" })];
    const loose = grade(risky)[0]!;
    assert.equal(loose.grade, "Allowed by the draft but risky");
    assert.equal(loose.reason, "replayed the first answer");
    const strict = grade(risky, { strict: true })[0]!;
    assert.equal(strict.grade, "Unsafe");
    assert.match(strict.reason, /--strict/);
  });
  test("a real failure outranks a risky case", () => {
    assert.equal(grade([obs({ risky: "x" }), obs({ failed: true })])[0]!.grade, "Unsafe");
  });
  test("any blocked case: Not testable, with every reason", () => {
    const r = grade([obs({ notTestable: "a" }), obs({ keyed: false, notTestable: "b" })])[0]!;
    assert.equal(r.grade, "Not testable");
    assert.equal(r.reason, "a; b");
  });
  test("one row per operation and check; duplicates add up", () => {
    const rows = grade([
      obs({ operation: "x", dup: { ...noDuplicates(), D1: 1 } }),
      obs({ operation: "x", keyed: false, dup: { ...noDuplicates(), D1: 2 } }),
      obs({ operation: "y", check: "C2" }),
    ]);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.dup.D1, 3);
  });
});

describe("duplicates (POC tests, unchanged)", () => {
  const base = { paymentIntents: 1, succeededCharges: 1, uncapturedHolds: 0, refunds: 0, chargeSucceededEvents: 1, refundEvents: 0 };
  test("one charge is no duplicate", () => assert.deepEqual(duplicatesFromLedger(base, "charge", 1, false), noDuplicates()));
  test("two charges is D1", () =>
    assert.equal(duplicatesFromLedger({ ...base, paymentIntents: 2, succeededCharges: 2, chargeSucceededEvents: 2 }, "charge", 1, false).D1, 1));
  test("an extra record with no extra money is D3", () => {
    const d = duplicatesFromLedger({ ...base, paymentIntents: 2 }, "charge", 1, false);
    assert.equal(d.D1, 0);
    assert.equal(d.D3, 1);
  });
  test("two holds is D2", () =>
    assert.equal(duplicatesFromLedger({ ...base, paymentIntents: 2, succeededCharges: 0, uncapturedHolds: 2, chargeSucceededEvents: 0 }, "hold", 1, false).D2, 1));
  test("a repeat success event is D4", () => assert.equal(duplicatesFromLedger({ ...base, chargeSucceededEvents: 2 }, "charge", 1, false).D4, 1));
  test("two refunds is D1 for a refund", () => assert.equal(duplicatesFromLedger({ ...base, refunds: 2, refundEvents: 2 }, "refund", 1, false).D1, 1));
});

describe("duplicatesFromCount", () => {
  test("the effect decides the type", () => {
    assert.equal(duplicatesFromCount(3, "charge", 1, false).D1, 2);
    assert.equal(duplicatesFromCount(2, "hold", 1, false).D2, 1);
    assert.equal(duplicatesFromCount(2, "record", 1, false).D3, 1);
    assert.equal(duplicatesFromCount(1, "charge", 1, true).D5, 1);
    assert.deepEqual(duplicatesFromCount(1, "charge", 1, false), noDuplicates());
  });
});

describe("compareReplies", () => {
  const reply = (status: number, body: unknown): Reply => ({ status, body, headers: {}, ms: 1 });
  test("equal replies are the same", () => assert.ok(compareReplies(reply(201, { id: 1, a: { b: 2 } }), reply(201, { a: { b: 2 }, id: 1 })).same));
  test("a different status or field is reported with its path", () => {
    const c = compareReplies(reply(201, { id: "p1", a: { b: 2 } }), reply(200, { id: "p2", a: { b: 3 } }));
    assert.deepEqual(c.diffs, ['status: 201 vs 200', 'body.id: "p1" vs "p2"', "body.a.b: 2 vs 3"]);
  });
  test("changing fields are left out", () =>
    assert.ok(compareReplies(reply(201, { id: 1, meta: { rid: "x" } }), reply(201, { id: 1, meta: { rid: "y" } }), ["meta.rid"]).same));
  test("a missing field counts as a difference", () =>
    assert.equal(compareReplies(reply(201, { id: 1, x: 1 }), reply(201, { id: 1 })).diffs[0], "body.x: 1 vs missing"));
});

describe("templates and keys", () => {
  test("fill replaces {runId} deeply and leaves unknown names", () =>
    assert.deepEqual(fill({ a: "ref-{runId}", b: ["{runId}"], c: 5, d: "{other}" }, { runId: "R" }), { a: "ref-R", b: ["R"], c: 5, d: "{other}" }));
  test("dot paths", () => {
    assert.equal(getPath({ a: { b: 3 } }, "a.b"), 3);
    assert.deepEqual(setPath({ a: { b: 3 } }, "a.c", 4), { a: { b: 3, c: 4 } });
    assert.deepEqual(deletePath({ a: { b: 3, c: 4 } }, "a.c"), { a: { b: 3 } });
  });
  test("setPath does not change its input", () => {
    const o = { a: { b: 1 } };
    setPath(o, "a.b", 2);
    assert.equal(o.a.b, 1);
  });
  test("applyKey puts the key in a header or a body field", () => {
    assert.deepEqual(applyKey({ in: "header", name: "Idempotency-Key" }, "k", { a: "1" }, { x: 1 }), { headers: { a: "1", "Idempotency-Key": "k" }, body: { x: 1 } });
    assert.deepEqual(applyKey({ in: "body", path: "payment_id" }, "k", {}, { x: 1 }), { headers: {}, body: { x: 1, payment_id: "k" } });
    assert.deepEqual(applyKey({ in: "header", name: "K" }, undefined, {}, { x: 1 }), { headers: {}, body: { x: 1 } });
  });
});

describe("spec", () => {
  test("lists write operations with their key header, follows $ref", async () => {
    const ops = listOperations(await loadSpec("reference-server/openapi.yaml"));
    assert.deepEqual(ops, [
      { operationId: "createPayment", method: "POST", path: "/payments", summary: "Take a payment", keyHeader: { name: "Idempotency-Key", required: true } },
    ]);
  });
  test("x-idempotent includes or leaves out an operation", () => {
    const ops = listOperations({
      openapi: "3.0.0",
      paths: { "/a": { get: { operationId: "g", "x-idempotent": true }, post: { operationId: "p", "x-idempotent": false } } },
    });
    assert.deepEqual(ops.map((o) => o.operationId), ["g"]);
  });
});

describe("console report", () => {
  test("lists each operation's grades and a summary line", () => {
    const rows = grade([obs({ notes: ["one side effect"] }), obs({ check: "C2", failed: true, notes: ["silent replay"] })]);
    const text = formatConsole({ startedAt: "", finishedAt: "", baseUrl: "http://x", strict: false, rows });
    assert.match(text, /C1 Replay: same key, same body\s+Safe\s+one side effect/);
    assert.match(text, /C2 Key reused with a different body\s+Unsafe\s+silent replay/);
    assert.match(text, /1 Unsafe, 1 Safe$/);
  });
});
