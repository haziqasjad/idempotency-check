// C3 Parallel requests with one key. N identical requests with the same key are sent at once.
// Passes when the counter sees one side effect and every other request got either a replay of
// the same answer or 409 (draft-09 section 2.6: a concurrent request SHOULD get a conflict).
// A request answered with anything else (a 5xx, a different id) is a different answer (D5).
import { compareReplies } from "../compare.js";
import type { CheckContext } from "../context.js";
import { describeDuplicates, duplicatesFromCount } from "../duplicates.js";
import { newKey } from "../key.js";
import { ok, type Reply } from "../request.js";
import type { Observation } from "../types.js";
import { NO_EFFECT, networkError, newObservation, statusList } from "./common.js";

export async function c3Parallel(ctx: CheckContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs = newObservation("C3", ctx, true, runId);
  const n = Math.max(2, ctx.op.parallel ?? 5);
  try {
    const req = ctx.build(runId, newKey());
    const settled = await Promise.allSettled(Array.from({ length: n }, () => ctx.send(req)));
    const replies = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    const errors = settled.flatMap((s) => (s.status === "rejected" ? [networkError(s.reason)] : []));
    replies.forEach((r, i) => obs.requests.push({ label: `parallel ${i + 1}`, status: r.status, ms: r.ms }));
    if (errors.length) obs.notes.push(`${errors.length} of ${n} requests got no reply (${[...new Set(errors)].join(", ")})`);

    const winner = replies.find(ok);
    if (!winner) {
      obs.notTestable = replies.length ? `none of the ${n} requests succeeded (statuses ${statusList(replies)})` : `none of the ${n} requests got a reply`;
      return [obs];
    }
    const counted = await ctx.count(runId);
    obs.count = counted.count;
    if (counted.count === 0) {
      obs.notTestable = NO_EFFECT(winner.status);
      return [obs];
    }

    const others = replies.filter((r) => r !== winner);
    const conflicts = others.filter((r) => r.status === 409);
    const replays: Reply[] = [];
    const wrong: { r: Reply; why: string }[] = [];
    for (const r of others) {
      if (r.status === 409) continue;
      const cmp = compareReplies(winner, r, ctx.op.changingFields);
      if (cmp.same) replays.push(r);
      else wrong.push({ r, why: cmp.diffs[0] ?? `status ${r.status}` });
    }
    obs.differentAnswer = wrong.length > 0;
    obs.diffs = wrong.map((w) => w.why);
    obs.dup = duplicatesFromCount(counted.count, ctx.op.effect ?? "charge", 1, wrong.length > 0);
    obs.failed = counted.count > 1 || wrong.length > 0;

    if (counted.count > 1) obs.notes.push(`${n} requests at once made ${counted.count} side effects (${describeDuplicates(obs.dup)})`);
    if (wrong.length) obs.notes.push(`${wrong.length} of ${n} got neither a replay nor 409: ${obs.diffs.slice(0, 2).join("; ")}`);
    if (!obs.failed) obs.notes.push(`one side effect from ${n} requests at once; ${replays.length} replayed, ${conflicts.length} got 409`);
  } catch (e) {
    obs.notTestable = `request or count failed: ${(e as Error).message}`;
  }
  return [obs];
}
