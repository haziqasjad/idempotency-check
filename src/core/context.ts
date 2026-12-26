// Everything a check needs for one operation: how to build a request for a case, send it,
// and count its side effects. Checks get this and return observations.
import { randomUUID } from "node:crypto";
import { readCount, type CountResult } from "./counter.js";
import { applyKey, DEFAULT_KEY } from "./key.js";
import { fetchTransport, type OutRequest, type Reply, type Transport } from "./request.js";
import { fill } from "./template.js";
import type { Config, Counter, KeyLocation, OperationConfig, UserAuth } from "./types.js";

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
  /** A run id for one case; every case gets its own so counts are exact. */
  newRunId(): string;
  /** Build a request: the example body (or override) with {runId} filled, the key applied. */
  build(runId: string, key: string | undefined, opts?: { bodyTemplate?: unknown; user?: string; baseUrl?: string }): OutRequest;
  send(req: OutRequest): Promise<Reply>;
  count(runId: string): Promise<CountResult>;
}

export function makeContext(config: Config, op: ResolvedOperation, counter: Counter, transport: Transport = fetchTransport): CheckContext {
  const users = config.users ?? {};
  const firstUser = Object.keys(users)[0];
  const userAuth = (name?: string): UserAuth => (name ? users[name] : firstUser ? users[firstUser] : undefined) ?? {};
  return {
    op,
    baseUrl: config.baseUrl,
    userNames: Object.keys(users),
    newRunId: () => `idem-${randomUUID()}`,
    build(runId, key, opts = {}) {
      const template = opts.bodyTemplate !== undefined ? opts.bodyTemplate : op.body;
      const filled = template === undefined ? undefined : fill(template, { runId });
      const baseHeaders = fill({ ...userAuth(opts.user).headers, ...op.headers }, { runId });
      const { headers, body } = applyKey(op.key, key, baseHeaders, filled);
      return { method: op.method, url: joinUrl(opts.baseUrl ?? config.baseUrl, fill(op.path, { runId })), headers, body };
    },
    send: (req) => transport(req, config.timeoutMs ?? 10_000),
    count: (runId) => readCount(counter, { runId, operation: op.id }, config.settleMs, config.timeoutMs),
  };
}

export function resolveKey(op: OperationConfig): KeyLocation {
  return op.key ?? DEFAULT_KEY;
}

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
}
