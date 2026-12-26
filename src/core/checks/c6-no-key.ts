// C6 No key sent. The same request is sent twice with no idempotency key, and the result is
// reported as one of:
//   key required          refused (4xx) with no side effect (draft-09 section 2.7 suggests 400)
//   deduplicated          one side effect even without a key
//   duplicates allowed    one side effect per request
// "Duplicates allowed" is informational and graded "Safe only with a key", which does not fail
// the run. When the operation sets requireKey: true, it is graded Unsafe.
import type { CheckContext } from "../context.js";
import { describeDuplicates, duplicatesFromCount } from "../duplicates.js";
import { clientError, ok } from "../request.js";
import type { Observation } from "../types.js";
import { NO_EFFECT, newObservation } from "./common.js";

export async function c6NoKey(ctx: CheckContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs = newObservation("C6", ctx, false, runId);
  try {
    const req = ctx.build(runId, undefined);
    const first = await ctx.send(req);
    const second = await ctx.send(req);
    obs.requests.push({ label: "no key", status: first.status, ms: first.ms }, { label: "no key again", status: second.status, ms: second.ms });
    const counted = await ctx.count(runId);
    obs.count = counted.count;

    if (clientError(first) && counted.count === 0) {
      obs.intended = 0;
      obs.notes.push(first.status === 400
        ? "key required: refused with 400, no side effect"
        : `key required: refused with ${first.status}, no side effect (draft-09 section 2.7 suggests 400)`);
      return [obs];
    }
    if (!ok(first)) {
      obs.notTestable = `request without a key failed with ${first.status}`;
      return [obs];
    }
    if (counted.count === 0) {
      obs.notTestable = NO_EFFECT(first.status);
      return [obs];
    }
    if (counted.count === 1) {
      obs.notes.push("deduplicated: one side effect from two requests without a key");
      return [obs];
    }
    obs.dup = duplicatesFromCount(counted.count, ctx.op.effect ?? "charge", 1, false);
    obs.failed = true;
    obs.informational = !ctx.op.requireKey;
    obs.notes.push(ctx.op.requireKey
      ? `key not required: ${counted.count} side effects from two requests without a key (${describeDuplicates(obs.dup)}), but this operation is marked requireKey`
      : `duplicates allowed: ${counted.count} side effects from two requests without a key (${describeDuplicates(obs.dup)})`);
  } catch (e) {
    obs.notTestable = `request or count failed: ${(e as Error).message}`;
  }
  return [obs];
}
