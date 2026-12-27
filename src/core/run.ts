// Run the chosen checks against each configured operation and grade the results.
import { c1Replay } from "./checks/c1-replay.js";
import { c2DifferentBody } from "./checks/c2-different-body.js";
import { c3Parallel } from "./checks/c3-parallel.js";
import { c4LostReply } from "./checks/c4-lost-reply.js";
import { c5Overlap } from "./checks/c5-overlap.js";
import { c6NoKey } from "./checks/c6-no-key.js";
import { c7CrossUser } from "./checks/c7-cross-user.js";
import { c8Expiry } from "./checks/c8-expiry.js";
import { makeContext, resolveKey, type CheckContext, type ResolvedOperation } from "./context.js";
import { grade } from "./grade.js";
import type { Transport } from "./request.js";
import { makeWebhookContext, type WebhookContext } from "../webhooks/context.js";
import { w1Duplicate } from "../webhooks/w1-duplicate.js";
import { w2OutOfOrder } from "../webhooks/w2-out-of-order.js";
import { w3BadSignature } from "../webhooks/w3-bad-signature.js";
import { w4TimeoutRetry } from "../webhooks/w4-timeout-retry.js";
import { findOperation, loadSpec } from "./spec.js";
import { OPT_IN_CHECKS, type CheckId, type Config, type Observation, type OperationConfig, type Report } from "./types.js";

type OperationCheckId = Exclude<CheckId, `W${number}`>;
type WebhookCheckId = Extract<CheckId, `W${number}`>;

export const CHECKS: Record<OperationCheckId, (ctx: CheckContext) => Promise<Observation[]>> = {
  C1: c1Replay,
  C2: c2DifferentBody,
  C3: c3Parallel,
  C4: c4LostReply,
  C5: c5Overlap,
  C6: c6NoKey,
  C7: c7CrossUser,
  C8: c8Expiry,
};
export const WEBHOOK_CHECKS: Record<WebhookCheckId, (ctx: WebhookContext) => Promise<Observation[]>> = {
  W1: w1Duplicate,
  W2: w2OutOfOrder,
  W3: w3BadSignature,
  W4: w4TimeoutRetry,
};
export const ALL_CHECKS = [...Object.keys(CHECKS), ...Object.keys(WEBHOOK_CHECKS)] as CheckId[];
/** What runs when no checks are named: everything except the opt-in checks. */
export const DEFAULT_CHECKS = ALL_CHECKS.filter((c) => !OPT_IN_CHECKS.includes(c));
const isWebhookCheck = (c: CheckId): c is WebhookCheckId => c.startsWith("W");

export interface RunOptions {
  checks?: CheckId[];
  /** Only these operation or webhook ids. */
  operations?: string[];
  /** Turn "Allowed by the draft but risky" warnings into Unsafe. */
  strict?: boolean;
  /** How requests are sent (default: fetch). The Playwright fixture passes its own. */
  transport?: Transport;
}

export async function runChecks(config: Config, opts: RunOptions = {}): Promise<Report> {
  const startedAt = new Date().toISOString();
  const named = opts.checks ?? config.checks;
  const checks = named ?? DEFAULT_CHECKS;
  for (const c of checks) if (!ALL_CHECKS.includes(c)) throw new Error(`unknown check ${c}; available: ${ALL_CHECKS.join(", ")}`);
  const opChecks = checks.filter((c): c is OperationCheckId => !isWebhookCheck(c));
  const whChecks = checks.filter(isWebhookCheck);

  const allOps = config.operations ?? [];
  const allWebhooks = config.webhooks ?? [];
  if (opts.operations) {
    for (const id of opts.operations) if (!allOps.some((o) => o.id === id) && !allWebhooks.some((w) => w.id === id)) throw new Error(`no operation or webhook "${id}" in the config`);
  }
  const pick = <T extends { id: string }>(xs: T[]) => (opts.operations ? xs.filter((x) => opts.operations!.includes(x.id)) : xs);
  const ops = await resolveOperations(config, pick(allOps));
  const webhooks = pick(allWebhooks);
  if (named) {
    if (opChecks.length && ops.length === 0 && !opts.operations) throw new Error(`${opChecks.join(", ")} need operations in the config`);
    if (whChecks.length && webhooks.length === 0 && !opts.operations) throw new Error(`${whChecks.join(", ")} need webhooks in the config`);
  }

  const observations: Observation[] = [];
  for (const op of ops) {
    if (!opChecks.length) break;
    const counter = op.counter ?? config.counter;
    if (!counter) throw new Error(`operation ${op.id} has no counter, and the config has no default counter`);
    const ctx = makeContext(config, op, counter, opts.transport, op.crossCheck ?? config.crossCheck);
    for (const c of opChecks) {
      for (const o of await CHECKS[c](ctx)) {
        const d = ctx.disagreement(o.runId);
        if (d) o.counterDisagreement = d;
        observations.push(o);
      }
    }
  }
  for (const wh of webhooks) {
    if (!whChecks.length) break;
    const counter = wh.counter ?? config.counter;
    if (!counter) throw new Error(`webhook ${wh.id} has no counter, and the config has no default counter`);
    const ctx = makeWebhookContext(config, wh, counter, opts.transport);
    for (const c of whChecks) observations.push(...(await WEBHOOK_CHECKS[c](ctx)));
  }
  const strict = opts.strict ?? config.strict ?? false;
  return { startedAt, finishedAt: new Date().toISOString(), baseUrl: config.baseUrl, strict, rows: grade(observations, { strict }) };
}

async function resolveOperations(config: Config, chosen: OperationConfig[]): Promise<ResolvedOperation[]> {
  if (chosen.length === 0) return [];
  const spec = config.spec ? await loadSpec(config.spec) : undefined;
  return chosen.map((op: OperationConfig) => {
    let { method, path } = op;
    if ((!method || !path) && spec) {
      const found = findOperation(spec, op.id);
      if (!found) throw new Error(`operation "${op.id}" has no method/path and is not an operationId in ${config.spec}`);
      method ??= found.method;
      path ??= found.path;
    }
    if (!method || !path) throw new Error(`operation "${op.id}" needs method and path (or a spec with that operationId)`);
    return { ...op, method: method.toUpperCase(), path, key: resolveKey(op) };
  });
}
