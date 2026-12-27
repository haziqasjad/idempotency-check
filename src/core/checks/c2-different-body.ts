// C2 Key reused with a different body. Passes when the second request is refused and the
// counter still sees one side effect. draft-ietf-httpapi-idempotency-key-header-09 section
// 2.7 suggests 422 for this; another 4xx passes with a note.
//
// A replay of the first answer (one side effect, same reply as the first) is graded
// "Allowed by the draft but risky": draft-09 section 2.4 lets a server that does not
// fingerprint bodies handle the request as a duplicate, but the caller is told its changed
// request went through. --strict turns it into Unsafe (decision 007). A 2xx that is NOT a
// replay of the first answer stays Unsafe: the record may have been silently overwritten.
import { compareReplies } from "../compare.js";
import type { CheckContext } from "../context.js";
import { duplicatesFromCount, describeDuplicates, noDuplicates } from "../duplicates.js";
import { newKey } from "../key.js";
import { clientError, ok } from "../request.js";
import { fill, getPath, setPath } from "../template.js";
import type { Observation } from "../types.js";
import { caseFailure } from "./common.js";

export async function c2DifferentBody(ctx: CheckContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs: Observation = {
    check: "C2", operation: ctx.op.id, keyed: true, runId, requests: [], intended: 1, failed: false, dup: noDuplicates(), notes: [],
  };
  try {
    const changed = differentTemplate(ctx);
    if (!changed) {
      obs.notTestable = "could not find a body field to change; set differentBody for this operation";
      return [obs];
    }
    const key = newKey();
    const firstReq = await ctx.build(runId, key);
    const secondReq = await ctx.build(runId, key, { bodyTemplate: resolveSecond(changed, firstReq.body, runId) });
    const first = await ctx.send(firstReq);
    const second = await ctx.send(secondReq);
    obs.requests.push({ label: "first", status: first.status, ms: first.ms }, { label: `changed ${changed.what}`, status: second.status, ms: second.ms });

    if (!ok(first)) {
      obs.notTestable = `first request failed with ${first.status}; fix the example body or auth`;
      return [obs];
    }
    const counted = await ctx.count(runId);
    obs.count = counted.count;
    if (counted.count === 0) {
      obs.notTestable = `the counter saw no side effect after a ${first.status} reply; check the count hook and that {runId} is in the body`;
      return [obs];
    }
    obs.dup = duplicatesFromCount(counted.count, ctx.op.effect ?? "charge", 1, false);
    const refused = clientError(second);

    if (counted.count > 1) {
      obs.failed = true;
      obs.notes.push(`the changed body made another side effect (${describeDuplicates(obs.dup)}), answered ${second.status}`);
    } else if (!refused) {
      const cmp = compareReplies(first, second, ctx.op.changingFields);
      if (cmp.same) {
        obs.risky = `replayed the first answer (${second.status}) for a changed body instead of refusing it: draft-09 section 2.4 allows this without body fingerprints, but the caller is told its changed request went through`;
        obs.notes.push(obs.risky);
      } else {
        obs.failed = true;
        obs.diffs = cmp.diffs;
        obs.notes.push(`not refused, and not a replay of the first answer: answered ${second.status} with ${cmp.diffs.slice(0, 2).join("; ")} (possible silent overwrite)`);
      }
    } else if (second.status === 422) {
      obs.notes.push("refused with 422, no extra side effect");
    } else {
      obs.notes.push(`refused with ${second.status}, no extra side effect (draft-09 section 2.7 suggests 422)`);
    }
  } catch (e) {
    obs.notTestable = caseFailure(e);
  }
  return [obs];
}

type Changed = { what: string; template?: unknown; fn?: (first: unknown) => unknown };

/** The second body: the user's differentBody, or the example body with one field changed. */
function differentTemplate(ctx: CheckContext): Changed | undefined {
  const { differentBody, body, key } = ctx.op;
  if (typeof differentBody === "function") return { what: "body", fn: differentBody as (first: unknown) => unknown };
  if (differentBody !== undefined) return { what: "body", template: differentBody };
  const skip = key.in === "body" ? key.path : undefined;
  const path = findChangeable(body, "", skip);
  if (!path) return undefined;
  const v = getPath(body, path);
  return { what: path, template: setPath(body, path, typeof v === "number" ? v + 1 : `${String(v)}-changed`) };
}

function resolveSecond(changed: Changed, firstBody: unknown, runId: string): unknown {
  if (changed.fn) return changed.fn(structuredClone(firstBody));
  return fill(changed.template, { runId });
}

/** First numeric leaf, else first string leaf without {runId}, skipping the key field. */
function findChangeable(v: unknown, path: string, skip?: string): string | undefined {
  const leaves: [string, unknown][] = [];
  const walk = (x: unknown, p: string) => {
    if (p && p === skip) return;
    if (x && typeof x === "object" && !Array.isArray(x)) {
      for (const [k, child] of Object.entries(x)) walk(child, p ? `${p}.${k}` : k);
    } else if (p) leaves.push([p, x]);
  };
  walk(v, path);
  return leaves.find(([, x]) => typeof x === "number")?.[0]
    ?? leaves.find(([, x]) => typeof x === "string" && !x.includes("{runId}"))?.[0];
}
