import { noDuplicates } from "../core/duplicates.js";
import type { CheckId, Observation } from "../core/types.js";
import type { WebhookContext } from "./context.js";

/** Webhook observations count as "with a key" (the event id), so a failure grades Unsafe. */
export function webhookObservation(check: CheckId, ctx: WebhookContext, runId: string): Observation {
  return { check, operation: ctx.wh.id, keyed: true, runId, requests: [], intended: 1, failed: false, dup: noDuplicates(), notes: [] };
}

export const accepted = (status: number) => status >= 200 && status < 300;
