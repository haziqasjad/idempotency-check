// W4 Retry after the handler timed out. The first delivery goes through the fault proxy, which
// holds the handler's reply, so the sender gives up after deliveryTimeoutMs, as a provider does,
// and delivers the same event again straight away, possibly while the handler is still working
// on the first one. Passes when the side effect happens once.
import { describeDuplicates, duplicatesFromCount } from "../core/duplicates.js";
import { withProxy } from "../core/proxy.js";
import type { Observation } from "../core/types.js";
import { accepted, webhookObservation } from "./common.js";
import type { WebhookContext } from "./context.js";

export async function w4TimeoutRetry(ctx: WebhookContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs = webhookObservation("W4", ctx, runId);
  const timeout = ctx.wh.deliveryTimeoutMs ?? 500;
  try {
    const firstUrl = ctx.delivery(runId, "x").url;
    await withProxy(new URL(firstUrl).origin, { kind: "hold", ms: 60_000 }, async (proxy) => {
      const eventId = ctx.newEventId();
      let timedOut = false;
      try {
        await ctx.send(ctx.delivery(runId, eventId, { baseUrl: proxy.url }), timeout);
      } catch {
        timedOut = true;
      }
      const retry = await ctx.send(ctx.delivery(runId, eventId));
      const first = await proxy.seen; // the handler has finished the first delivery
      obs.requests.push({ label: `first (sender gave up at ${timeout}ms)`, status: first.status, ms: first.ms }, { label: "retry", status: retry.status, ms: retry.ms });
      if (!timedOut) {
        obs.notTestable = "the first delivery did not time out";
        return;
      }
      if (!accepted(first.status) && !accepted(retry.status)) {
        obs.notTestable = `the handler refused a correctly signed event (${first.status}, ${retry.status}); check the secret, signer and example event`;
        return;
      }
      const counted = await ctx.count(runId);
      obs.count = counted.count;
      if (counted.count === 0) {
        obs.notTestable = "the counter saw no side effect; check the count hook and that {runId} is in the event";
        return;
      }
      obs.dup = duplicatesFromCount(counted.count, ctx.wh.effect ?? "record", 1, false);
      obs.failed = counted.count > 1;
      obs.notes.push(obs.failed
        ? `a retry after the sender timed out made ${counted.count} side effects (${describeDuplicates(obs.dup)}); the handler took ${first.ms}ms on the first delivery`
        : `one side effect; the retry was answered ${retry.status} (the first delivery took ${first.ms}ms)`);
    });
  } catch (e) {
    obs.notTestable = `delivery or count failed: ${(e as Error).message}`;
  }
  return [obs];
}
