// W2 Events out of order. The configured events (in their real order, for example "succeeded"
// then "refunded") are delivered in reverse. Like a provider, any delivery the handler refuses
// is retried afterwards, up to three rounds. Passes when the final state is the expected one:
// either the handler coped with the order, or it asked for a retry and got it right then.
import { isDeepStrictEqual } from "node:util";
import type { Observation } from "../core/types.js";
import { accepted, webhookObservation } from "./common.js";
import type { WebhookContext } from "./context.js";

const ROUNDS = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function w2OutOfOrder(ctx: WebhookContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs = webhookObservation("W2", ctx, runId);
  const ooo = ctx.wh.outOfOrder;
  if (!ooo || ooo.events.length < 2) {
    obs.notTestable = "W2 needs outOfOrder with at least two events, a state reader and the expected final state";
    return [obs];
  }
  try {
    const events = ooo.events.map((template, i) => ({ template, eventId: ctx.newEventId(), n: i + 1 }));
    let pending = [...events].reverse();
    let refused = 0;
    for (let round = 0; round <= ROUNDS && pending.length; round++) {
      if (round > 0) await sleep(50);
      const next: typeof pending = [];
      for (const ev of pending) {
        const r = await ctx.send(ctx.delivery(runId, ev.eventId, { template: ev.template }));
        obs.requests.push({ label: `${round ? "retry of " : ""}event ${ev.n}`, status: r.status, ms: r.ms });
        if (!accepted(r.status)) next.push(ev);
      }
      refused += next.length;
      pending = next;
    }
    const state = await ctx.readState(runId);
    const right = isDeepStrictEqual(state, ooo.expected);
    obs.failed = !right || pending.length > 0;
    if (!right) obs.notes.push(`final state ${JSON.stringify(state)} after events arrived in reverse order; expected ${JSON.stringify(ooo.expected)}`);
    else if (pending.length) obs.notes.push(`${pending.length} event(s) were still refused after ${ROUNDS} retries`);
    else obs.notes.push(refused ? `final state is right; the handler asked for ${refused} retr${refused === 1 ? "y and handled it" : "ies and handled them"}` : "final state is right with events in reverse order");
  } catch (e) {
    obs.notTestable = `delivery or state read failed: ${(e as Error).message}`;
  }
  return [obs];
}
