// C1 Replay: the same request sent twice, once with one key and once with no key.
// Passes when the keyed retry gets the same answer (status and body, minus changing fields)
// and the counter sees one side effect. The keyless case decides "Safe only with a key".
// draft-ietf-httpapi-idempotency-key-header-09 section 2.6: a duplicate request SHOULD get
// "a response consistent with the request being completed".
import { compareReplies } from "../compare.js";
import type { CheckContext } from "../context.js";
import { duplicatesFromCount, describeDuplicates, noDuplicates } from "../duplicates.js";
import { newKey } from "../key.js";
import { clientError, ok } from "../request.js";
import type { Observation } from "../types.js";
import { caseFailure } from "./common.js";

export async function c1Replay(ctx: CheckContext): Promise<Observation[]> {
  return [await replayCase(ctx, true), await replayCase(ctx, false)];
}

async function replayCase(ctx: CheckContext, keyed: boolean): Promise<Observation> {
  const runId = ctx.newRunId();
  const obs: Observation = {
    check: "C1", operation: ctx.op.id, keyed, runId, requests: [], intended: 1, failed: false, dup: noDuplicates(), notes: [],
  };
  const tag = keyed ? "with a key" : "without a key";
  try {
    const req = await ctx.build(runId, keyed ? newKey() : undefined);
    const first = await ctx.send(req);
    const second = await ctx.send(req);
    obs.requests.push({ label: "first", status: first.status, ms: first.ms }, { label: "retry", status: second.status, ms: second.ms });

    const counted = await ctx.count(runId);
    obs.count = counted.count;
    if (!counted.stable) obs.notes.push(`count was still changing (${counted.reads.join(" then ")})`);

    if (!ok(first)) {
      if (!keyed && clientError(first) && counted.count === 0) {
        obs.intended = 0;
        obs.notes.push(`refused without a key (${first.status}), no side effect`);
        return obs;
      }
      obs.notTestable = `first request ${tag} failed with ${first.status}; fix the example body or auth`;
      return obs;
    }
    if (counted.count === 0) {
      obs.notTestable = `the counter saw no side effect after a ${first.status} reply; check the count hook and that {runId} is in the body`;
      return obs;
    }

    let differentAnswer = false;
    if (keyed) {
      const cmp = compareReplies(first, second, ctx.op.changingFields);
      differentAnswer = !cmp.same;
      obs.differentAnswer = differentAnswer;
      obs.diffs = cmp.diffs;
    }
    obs.dup = duplicatesFromCount(counted.count, ctx.op.effect ?? "charge", 1, differentAnswer);
    obs.failed = counted.count > 1 || differentAnswer;

    if (counted.count > 1) obs.notes.push(`${counted.count} side effects for one intended (${describeDuplicates(obs.dup)})`);
    if (differentAnswer) obs.notes.push(`retry got a different answer: ${obs.diffs!.slice(0, 3).join("; ")}`);
    if (!obs.failed) obs.notes.push(keyed ? "one side effect, same answer on retry" : "one side effect even without a key");
  } catch (e) {
    obs.notTestable = caseFailure(e, tag);
  }
  return obs;
}
