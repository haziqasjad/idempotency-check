// C5 Retry overlaps a slow reply. The first request goes through the fault proxy, which holds
// its reply for holdMs (decision 004). The client retries with the same key before that reply
// arrives. If the server is still working, the retry should get 409 (draft-09 sections 2.6 and
// 2.7; Spree adds Retry-After). If it has finished, the retry should get the same answer.
// Fails on a second side effect, or on any other answer, such as an error while the payment
// went through (D5, seen in the POC's T5 runs).
import { compareReplies } from "../compare.js";
import type { CheckContext } from "../context.js";
import { describeDuplicates, duplicatesFromCount } from "../duplicates.js";
import { newKey } from "../key.js";
import { withProxy } from "../proxy.js";
import { ok } from "../request.js";
import type { Observation } from "../types.js";
import { NO_EFFECT, newObservation, sleep } from "./common.js";

export async function c5Overlap(ctx: CheckContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs = newObservation("C5", ctx, true, runId);
  const holdMs = ctx.op.holdMs ?? 300;
  const delay = ctx.op.overlapDelayMs ?? 20;
  try {
    await withProxy(ctx.baseUrl, { kind: "hold", ms: holdMs }, async (proxy) => {
      const key = newKey();
      const firstP = ctx.send(ctx.build(runId, key, { baseUrl: proxy.url }));
      firstP.catch(() => {});
      await sleep(delay);
      const retry = await ctx.send(ctx.build(runId, key));
      const first = await firstP;
      obs.requests.push({ label: `first (reply held ${holdMs}ms)`, status: first.status, ms: first.ms }, { label: `retry at ${delay}ms`, status: retry.status, ms: retry.ms });

      if (!ok(first)) {
        obs.notTestable = `first request failed with ${first.status}; fix the example body or auth`;
        return;
      }
      const counted = await ctx.count(runId);
      obs.count = counted.count;
      if (counted.count === 0) {
        obs.notTestable = NO_EFFECT(first.status);
        return;
      }

      let wrong: string | undefined;
      if (retry.status === 409) {
        const ra = retry.headers["retry-after"];
        obs.notes.push(ra ? `retry got 409 with Retry-After: ${ra}` : "retry got 409 (no Retry-After header)");
      } else if (ok(retry)) {
        const cmp = compareReplies(first, retry, ctx.op.changingFields);
        if (cmp.same) obs.notes.push("retry got the same answer as the first request");
        else wrong = `retry got a different answer: ${cmp.diffs.slice(0, 2).join("; ")}`;
      } else {
        wrong = `retry was answered ${retry.status} while the first request succeeded (${first.status})`;
      }
      obs.differentAnswer = !!wrong;
      obs.dup = duplicatesFromCount(counted.count, ctx.op.effect ?? "charge", 1, !!wrong);
      obs.failed = counted.count > 1 || !!wrong;
      // Most serious first: an extra side effect, then a wrong answer.
      if (wrong) obs.notes.unshift(wrong);
      if (counted.count > 1) obs.notes.unshift(`overlapping retry made ${counted.count} side effects (${describeDuplicates(obs.dup)})`);
    });
  } catch (e) {
    obs.notTestable = `request or count failed: ${(e as Error).message}`;
  }
  return [obs];
}
