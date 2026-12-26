// W1 Same event delivered twice. Providers deliver "at least once", so the same event (same id,
// fresh signature) can arrive again. Passes when the handler's side effect happens once.
import { describeDuplicates, duplicatesFromCount } from "../core/duplicates.js";
import type { Observation } from "../core/types.js";
import { accepted, webhookObservation } from "./common.js";
import type { WebhookContext } from "./context.js";

export async function w1Duplicate(ctx: WebhookContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs = webhookObservation("W1", ctx, runId);
  try {
    const eventId = ctx.newEventId();
    const first = await ctx.send(ctx.delivery(runId, eventId));
    const again = await ctx.send(ctx.delivery(runId, eventId));
    obs.requests.push({ label: "delivery", status: first.status, ms: first.ms }, { label: "same event again", status: again.status, ms: again.ms });
    if (!accepted(first.status)) {
      obs.notTestable = `the handler refused a correctly signed event with ${first.status}; check the secret, signer and example event`;
      return [obs];
    }
    const counted = await ctx.count(runId);
    obs.count = counted.count;
    if (counted.count === 0) {
      obs.notTestable = `the counter saw no side effect after a ${first.status} reply; check the count hook and that {runId} is in the event`;
      return [obs];
    }
    obs.dup = duplicatesFromCount(counted.count, ctx.wh.effect ?? "record", 1, false);
    obs.failed = counted.count > 1;
    obs.notes.push(obs.failed
      ? `the same event delivered twice made ${counted.count} side effects (${describeDuplicates(obs.dup)})`
      : `one side effect; the repeat was answered ${again.status}`);
  } catch (e) {
    obs.notTestable = `delivery or count failed: ${(e as Error).message}`;
  }
  return [obs];
}
