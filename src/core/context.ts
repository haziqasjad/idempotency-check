// Everything a check needs for one operation: how to build a request for a case, send it,
// and count its side effects. Checks get this and return observations.
//
// A case is one run id. With a setup hook (decision 009), the case also holds the values the
// hook returned, once per user: the first request a user sends in a case runs the hook for
// that user. Counting then reads the counter once per set-up user and adds the counts up, so
// a check with two users (C7) counts both users' carts.
import { randomUUID } from "node:crypto";
import { readCount, type CountResult } from "./counter.js";
import { applyKey, DEFAULT_KEY } from "./key.js";
import { fetchTransport, type OutRequest, type Reply, type Transport } from "./request.js";
import { joinUrl, runSetup } from "./setup.js";
import { fill } from "./template.js";
import type { Config, Counter, KeyLocation, OperationConfig, SetupHook, UserAuth } from "./types.js";

export interface ResolvedOperation extends OperationConfig {
  method: string;
  path: string;
  key: KeyLocation;
}

export interface CheckContext {
  op: ResolvedOperation;
  /** The real server, for the fault proxy to forward to. */
  baseUrl: string;
  /** Names of the configured users, in order. */
  userNames: string[];
  /** Per-request timeout, in ms. */
  timeoutMs: number;
  /** A run id for one case; every case gets its own so counts are exact. */
  newRunId(): string;
  /**
   * Build a request: the example body (or override) with {runId} and the setup values filled
   * in, and the key applied. Runs the setup hook for this case and user if it has not run yet;
   * a failed setup throws SetupError.
   */
  build(runId: string, key: string | undefined, opts?: { bodyTemplate?: unknown; user?: string; baseUrl?: string }): Promise<OutRequest>;
  send(req: OutRequest): Promise<Reply>;
  /** Side effects of the case: one counter read per set-up user, added up. */
  count(runId: string): Promise<CountResult>;
  /** How the cross-check counter disagreed with the counter in this case, if it did. */
  disagreement(runId: string): string | undefined;
}

export function makeContext(config: Config, op: ResolvedOperation, counter: Counter, transport: Transport = fetchTransport, crossCheck?: Counter): CheckContext {
  const users = config.users ?? {};
  const firstUser = Object.keys(users)[0];
  const userAuth = (name?: string): UserAuth => (name ? users[name] : firstUser ? users[firstUser] : undefined) ?? {};
  const hook: SetupHook | undefined = op.setup ?? config.setup;
  const timeoutMs = config.timeoutMs ?? 10_000;
  /** runId -> user ("" when no users are configured) -> setup values. */
  const cases = new Map<string, Map<string, Promise<Record<string, string>>>>();
  const disagreements = new Map<string, string>();

  const varsFor = (runId: string, user?: string): Promise<Record<string, string>> => {
    const name = user ?? firstUser ?? "";
    let perUser = cases.get(runId);
    if (!perUser) cases.set(runId, (perUser = new Map()));
    let vars = perUser.get(name);
    if (!vars) {
      vars = hook
        ? runSetup({ hook, runId, operation: op.id, user: name || undefined, userHeaders: { ...userAuth(user).headers }, baseUrl: config.baseUrl, transport, timeoutMs })
        : Promise.resolve({});
      perUser.set(name, vars);
    }
    return vars;
  };

  return {
    op,
    baseUrl: config.baseUrl,
    userNames: Object.keys(users),
    timeoutMs,
    newRunId: () => `idem-${randomUUID()}`,
    async build(runId, key, opts = {}) {
      const vars = { ...(await varsFor(runId, opts.user)), runId };
      const template = opts.bodyTemplate !== undefined ? opts.bodyTemplate : op.body;
      const filled = template === undefined ? undefined : fill(template, vars);
      const baseHeaders = fill({ ...userAuth(opts.user).headers, ...op.headers }, vars);
      const { headers, body } = applyKey(op.key, key, baseHeaders, filled);
      return { method: op.method, url: joinUrl(opts.baseUrl ?? config.baseUrl, fill(op.path, vars)), headers, body };
    },
    send: (req) => transport(req, timeoutMs),
    async count(runId) {
      // Without a setup hook there are no per-user values: one read covers the case.
      const perUser = cases.get(runId);
      const sets = hook && perUser && perUser.size ? await Promise.all([...perUser.values()]) : [{}];
      const readAll = (c: Counter) => Promise.all(sets.map((vars) => readCount(c, { runId, operation: op.id, vars }, config.settleMs, config.timeoutMs)));
      const [results, cross] = await Promise.all([readAll(counter), crossCheck ? readAll(crossCheck) : undefined]);
      const total = (rs: CountResult[], i: number) => rs.reduce((t, r) => t + r.reads[i]!, 0);
      const reads = [total(results, 0), total(results, 1)];
      if (cross) {
        const other = total(cross, 1);
        if (other !== reads[1]) disagreements.set(runId, `counters disagree: counter ${reads[1]}, cross-check ${other}`);
      }
      return { count: reads[1]!, reads, stable: results.every((r) => r.stable) };
    },
    disagreement: (runId) => disagreements.get(runId),
  };
}

export function resolveKey(op: OperationConfig): KeyLocation {
  return op.key ?? DEFAULT_KEY;
}
