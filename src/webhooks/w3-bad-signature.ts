// W3 Bad or missing signature. A correctly signed delivery must be accepted (or the check
// cannot tell anything). Then each bad delivery (no signature, wrong secret, body changed
// after signing, and an old timestamp when the signature has a time limit) must be refused
// with no side effect. Each case uses its own run id, so its count is its own.
import { describeDuplicates, duplicatesFromCount } from "../core/duplicates.js";
import type { Observation } from "../core/types.js";
import { accepted, webhookObservation } from "./common.js";
import type { Signing, WebhookContext } from "./context.js";

const CASES: { signing: Signing; label: string }[] = [
  { signing: "none", label: "no signature" },
  { signing: "wrong-secret", label: "signed with the wrong secret" },
  { signing: "tampered", label: "body changed after signing" },
  { signing: "stale", label: "old timestamp" },
];

export async function w3BadSignature(ctx: WebhookContext): Promise<Observation[]> {
  const controlRun = ctx.newRunId();
  const obs = webhookObservation("W3", ctx, controlRun);
  obs.intended = 0;
  try {
    const control = await ctx.send(ctx.delivery(controlRun, ctx.newEventId()));
    obs.requests.push({ label: "correctly signed (control)", status: control.status, ms: control.ms });
    if (!accepted(control.status) || (await ctx.count(controlRun)).count === 0) {
      obs.notTestable = `a correctly signed event was not handled (${control.status}); check the secret, signer and counter`;
      return [obs];
    }
    const bad: string[] = [];
    let extra = 0;
    const cases = CASES.filter((c) => c.signing !== "stale" || ctx.tolerance !== undefined);
    for (const c of cases) {
      const runId = ctx.newRunId();
      const r = await ctx.send(ctx.delivery(runId, ctx.newEventId(), { signing: c.signing }));
      obs.requests.push({ label: c.label, status: r.status, ms: r.ms });
      const n = (await ctx.count(runId)).count;
      extra += n;
      if (n > 0) bad.push(`${c.label}: handled anyway (${n} side effect${n === 1 ? "" : "s"}, answered ${r.status})`);
      else if (accepted(r.status)) bad.push(`${c.label}: answered ${r.status} instead of refusing it`);
    }
    obs.count = extra;
    obs.dup = duplicatesFromCount(extra, ctx.wh.effect ?? "record", 0, false);
    obs.failed = bad.length > 0;
    if (obs.failed) obs.notes.push(`${bad.join("; ")}${extra ? ` (${describeDuplicates(obs.dup)})` : ""}`);
    else obs.notes.push(`refused all ${cases.length} badly signed deliveries with no side effect (${cases.map((c) => c.label).join(", ")})`);
  } catch (e) {
    obs.notTestable = `delivery or count failed: ${(e as Error).message}`;
  }
  return [obs];
}
