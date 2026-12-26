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
import { findOperation, loadSpec } from "./spec.js";
import { OPT_IN_CHECKS, type CheckId, type Config, type Observation, type OperationConfig, type Report } from "./types.js";

export const CHECKS: Record<CheckId, (ctx: CheckContext) => Promise<Observation[]>> = {
  C1: c1Replay,
  C2: c2DifferentBody,
  C3: c3Parallel,
  C4: c4LostReply,
  C5: c5Overlap,
  C6: c6NoKey,
  C7: c7CrossUser,
  C8: c8Expiry,
};
export const ALL_CHECKS = Object.keys(CHECKS) as CheckId[];
/** What runs when no checks are named: everything except the opt-in checks. */
export const DEFAULT_CHECKS = ALL_CHECKS.filter((c) => !OPT_IN_CHECKS.includes(c));

export interface RunOptions {
  checks?: CheckId[];
  /** Only these operation ids. */
  operations?: string[];
  /** Turn "Allowed by the draft but risky" warnings into Unsafe. */
  strict?: boolean;
  /** How requests are sent (default: fetch). The Playwright fixture passes its own. */
  transport?: Transport;
}

export async function runChecks(config: Config, opts: RunOptions = {}): Promise<Report> {
  const startedAt = new Date().toISOString();
  const checks = opts.checks ?? config.checks ?? DEFAULT_CHECKS;
  for (const c of checks) if (!(c in CHECKS)) throw new Error(`unknown check ${c}; available: ${ALL_CHECKS.join(", ")}`);
  const ops = await resolveOperations(config, opts.operations);

  const observations: Observation[] = [];
  for (const op of ops) {
    const counter = op.counter ?? config.counter;
    if (!counter) throw new Error(`operation ${op.id} has no counter, and the config has no default counter`);
    const ctx = makeContext(config, op, counter, opts.transport);
    for (const c of checks) observations.push(...(await CHECKS[c](ctx)));
  }
  const strict = opts.strict ?? config.strict ?? false;
  return { startedAt, finishedAt: new Date().toISOString(), baseUrl: config.baseUrl, strict, rows: grade(observations, { strict }) };
}

async function resolveOperations(config: Config, only?: string[]): Promise<ResolvedOperation[]> {
  const chosen = only ? config.operations.filter((o) => only.includes(o.id)) : config.operations;
  if (only) for (const id of only) if (!chosen.some((o) => o.id === id)) throw new Error(`no operation "${id}" in the config`);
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
