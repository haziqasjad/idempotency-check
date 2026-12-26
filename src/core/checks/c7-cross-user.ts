// C7 The same key from two different users. User A sends a request; user B sends the same body
// with the same key. Passes when B's request is handled as B's own: two side effects in all,
// and B is not sent A's reply. draft-09 section 5 warns that keys not scoped to the client let
// one client fetch another client's cached response; Spree scopes keys per caller.
// A leak of A's reply to B is a security finding.
import { compareReplies } from "../compare.js";
import type { CheckContext } from "../context.js";
import { newKey } from "../key.js";
import { ok } from "../request.js";
import type { Observation } from "../types.js";
import { NO_EFFECT, newObservation } from "./common.js";

export async function c7CrossUser(ctx: CheckContext): Promise<Observation[]> {
  const runId = ctx.newRunId();
  const obs = newObservation("C7", ctx, true, runId);
  obs.intended = 2;
  const [userA, userB] = ctx.userNames;
  if (!userA || !userB) {
    obs.notTestable = "C7 needs two users in config.users";
    return [obs];
  }
  try {
    const key = newKey();
    const a = await ctx.send(ctx.build(runId, key, { user: userA }));
    const b = await ctx.send(ctx.build(runId, key, { user: userB }));
    obs.requests.push({ label: userA, status: a.status, ms: a.ms }, { label: `${userB}, same key`, status: b.status, ms: b.ms });
    if (!ok(a)) {
      obs.notTestable = `first user's request failed with ${a.status}; fix the example body or auth`;
      return [obs];
    }
    if (b.status === 401 || b.status === 403) {
      obs.notTestable = `second user's request was refused with ${b.status}; check that user's auth headers`;
      return [obs];
    }
    const counted = await ctx.count(runId);
    obs.count = counted.count;
    if (counted.count === 0) {
      obs.notTestable = NO_EFFECT(a.status);
      return [obs];
    }
    const sameAsA = ok(b) && compareReplies(a, b, ctx.op.changingFields).same;
    if (sameAsA) {
      obs.failed = true;
      obs.notes.push(`security: ${userB} was sent ${userA}'s reply for the same key (${counted.count} side effect${counted.count === 1 ? "" : "s"}); keys are not scoped per user`);
    } else if (!ok(b)) {
      obs.failed = true;
      obs.notes.push(`${userB} was refused with ${b.status} because ${userA} had used the same key; keys are not scoped per user`);
    } else if (counted.count !== 2) {
      obs.failed = true;
      obs.notes.push(`expected one side effect per user (2), counted ${counted.count}`);
    } else {
      obs.notes.push("each user got their own result; keys are scoped per user");
    }
  } catch (e) {
    obs.notTestable = `request or count failed: ${(e as Error).message}`;
  }
  return [obs];
}
