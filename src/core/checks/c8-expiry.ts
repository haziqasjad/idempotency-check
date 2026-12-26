// C8 Key expiry (opt-in, because it waits for the key's time-to-live). The user states the
// time-to-live (keyTtlMs). The key is used once, then again just before the stated expiry
// (must be replayed: still one side effect), then again just after it (must be handled as
// new: a second side effect). draft-09 section 2.3: a resource SHOULD publish its expiry
// policy; this checks that it keeps to it. Spree states 24 hours.
import type { CheckContext } from "../context.js";
import { newKey } from "../key.js";
import { ok } from "../request.js";
import type { Observation } from "../types.js";
import { NO_EFFECT, newObservation, sleep } from "./common.js";

export async function c8Expiry(ctx: CheckContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs = newObservation("C8", ctx, true, runId);
  const ttl = ctx.op.keyTtlMs;
  if (!ttl || ttl <= 0) {
    obs.notTestable = "C8 needs keyTtlMs (the key's stated time-to-live) on this operation";
    return [obs];
  }
  const margin = ctx.op.expiryMarginMs ?? Math.max(50, Math.round(ttl * 0.2));
  try {
    const req = ctx.build(runId, newKey());
    const t0 = Date.now();
    const first = await ctx.send(req);
    obs.requests.push({ label: "first", status: first.status, ms: first.ms });
    if (!ok(first)) {
      obs.notTestable = `first request failed with ${first.status}; fix the example body or auth`;
      return [obs];
    }
    await sleep(Math.max(0, t0 + ttl - margin - Date.now()));
    const before = await ctx.send(req);
    obs.requests.push({ label: `at ${Date.now() - t0}ms (before expiry)`, status: before.status, ms: before.ms });
    const countBefore = (await ctx.count(runId)).count;
    if (countBefore === 0) {
      obs.notTestable = NO_EFFECT(first.status);
      return [obs];
    }
    await sleep(Math.max(0, t0 + ttl + margin - Date.now()));
    const after = await ctx.send(req);
    obs.requests.push({ label: `at ${Date.now() - t0}ms (after expiry)`, status: after.status, ms: after.ms });
    const countAfter = (await ctx.count(runId)).count;
    obs.count = countAfter;
    obs.intended = 2;

    if (countBefore > 1) {
      obs.failed = true;
      obs.notes.push(`key expired too early: a second side effect before the stated ${ttl}ms time-to-live`);
    } else if (countAfter < 2) {
      obs.failed = true;
      obs.notes.push(`key did not expire: still replayed ${margin}ms after the stated ${ttl}ms time-to-live`);
    } else {
      obs.notes.push(`replayed before the stated ${ttl}ms time-to-live, handled as new after it`);
    }
  } catch (e) {
    obs.notTestable = `request or count failed: ${(e as Error).message}`;
  }
  return [obs];
}
