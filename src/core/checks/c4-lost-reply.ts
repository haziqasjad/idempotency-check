// C4 Lost reply, then a retry. The first request goes through the fault proxy, which lets the
// server finish and then drops the reply (decision 004). The client retries the same request
// directly, once with the same key and once with no key at all.
// Passes when the counter sees one side effect and, with a key, the retry's answer matches the
// reply the proxy saw (what the first request would have been told). D1 and D5 (the POC's T1).
import { compareReplies } from "../compare.js";
import type { CheckContext } from "../context.js";
import { describeDuplicates, duplicatesFromCount } from "../duplicates.js";
import { newKey } from "../key.js";
import { withProxy } from "../proxy.js";
import { clientError, ok, type Reply } from "../request.js";
import type { Observation } from "../types.js";
import { caseFailure, NO_EFFECT, newObservation, sleep } from "./common.js";

export async function c4LostReply(ctx: CheckContext): Promise<Observation[]> {
  return [await lostReplyCase(ctx, true), await lostReplyCase(ctx, false)];
}

async function lostReplyCase(ctx: CheckContext, keyed: boolean): Promise<Observation> {
  const runId = ctx.newRunId();
  const obs = newObservation("C4", ctx, keyed, runId);
  const tag = keyed ? "with a key" : "without a key";
  const key = keyed ? newKey() : undefined;
  try {
    await withProxy(ctx.baseUrl, { kind: "drop" }, async (proxy) => {
      // Built outside the try below, so a failed setup is reported, not mistaken for the drop.
      const first = await ctx.build(runId, key, { baseUrl: proxy.url });
      let delivered: Reply | undefined;
      try {
        delivered = await ctx.send(first);
      } catch {
        // expected: the proxy closed the connection after the server answered
      }
      if (delivered) {
        obs.notTestable = "the fault proxy did not drop the reply";
        return;
      }
      // Never wait forever: if the request never reached the proxy, say so.
      const seen = await Promise.race([
        proxy.seen,
        sleep(ctx.timeoutMs).then(() => { throw new Error("the first request never reached the fault proxy"); }),
      ]);
      const retry = await ctx.send(await ctx.build(runId, key));
      obs.requests.push({ label: "first (reply dropped)", status: seen.status, ms: seen.ms }, { label: "retry", status: retry.status, ms: retry.ms });

      const counted = await ctx.count(runId);
      obs.count = counted.count;
      if (!ok(seen)) {
        if (!keyed && clientError(seen) && counted.count === 0) {
          obs.intended = 0;
          obs.notes.push(`refused without a key (${seen.status}), no side effect`);
          return;
        }
        obs.notTestable = `first request ${tag} failed with ${seen.status}; fix the example body or auth`;
        return;
      }
      if (counted.count === 0) {
        obs.notTestable = NO_EFFECT(seen.status);
        return;
      }
      let differentAnswer = false;
      if (keyed) {
        const cmp = compareReplies(seen, retry, ctx.op.changingFields);
        differentAnswer = !cmp.same;
        obs.differentAnswer = differentAnswer;
        obs.diffs = cmp.diffs;
      }
      obs.dup = duplicatesFromCount(counted.count, ctx.op.effect ?? "charge", 1, differentAnswer);
      obs.failed = counted.count > 1 || differentAnswer;
      if (counted.count > 1) obs.notes.push(`retry after a lost reply made ${counted.count} side effects (${describeDuplicates(obs.dup)})`);
      if (differentAnswer) obs.notes.push(`retry was told something other than the lost reply: ${obs.diffs!.slice(0, 2).join("; ")}`);
      if (!obs.failed) obs.notes.push(keyed ? "one side effect; the retry got the answer the lost reply had" : "one side effect even without a key");
    });
  } catch (e) {
    obs.notTestable = caseFailure(e, tag);
  }
  return obs;
}
