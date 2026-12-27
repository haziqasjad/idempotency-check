// Everything a webhook check needs: build a signed (or badly signed) delivery of the example
// event, send it, count the side effect and read the final state.
import { randomBytes, randomUUID } from "node:crypto";
import { readCount, readValue, type CountResult } from "../core/counter.js";
import { fetchTransport, type OutRequest, type Reply, type Transport } from "../core/request.js";
import { fill } from "../core/template.js";
import type { Config, Counter, WebhookConfig } from "../core/types.js";
import { signerFor, toleranceFor } from "./signers.js";

/** How a delivery is signed: correctly, or one of the ways W3 gets it wrong. */
export type Signing = "valid" | "none" | "wrong-secret" | "tampered" | "stale";

export interface WebhookContext {
  wh: WebhookConfig;
  tolerance?: number;
  newRunId(): string;
  newEventId(): string;
  /** A delivery of the example event (or another template), filled with runId and eventId. */
  delivery(runId: string, eventId: string, opts?: { template?: unknown; signing?: Signing; baseUrl?: string }): OutRequest;
  send(req: OutRequest, timeoutMs?: number): Promise<Reply>;
  count(runId: string): Promise<CountResult>;
  readState(runId: string): Promise<unknown>;
}

export function makeWebhookContext(config: Config, wh: WebhookConfig, counter: Counter, transport: Transport = fetchTransport): WebhookContext {
  const signer = signerFor(wh);
  const tolerance = toleranceFor(wh);
  const target = /^https?:\/\//.test(wh.url) ? new URL(wh.url) : new URL(config.baseUrl.replace(/\/+$/, "") + "/" + wh.url.replace(/^\/+/, ""));
  return {
    wh,
    tolerance,
    newRunId: () => `idem-${randomUUID()}`,
    newEventId: () => `evt_idem_${randomBytes(10).toString("hex")}`,
    delivery(runId, eventId, opts = {}) {
      const event = fill(opts.template ?? wh.event, { runId, eventId });
      const payload = JSON.stringify(event);
      const signing = opts.signing ?? "valid";
      const now = Math.floor(Date.now() / 1000);
      let sent = payload;
      let sig: Record<string, string> = {};
      if (signing === "valid") sig = signer({ payload, secret: wh.secret, timestamp: now });
      if (signing === "wrong-secret") sig = signer({ payload, secret: `wrong_${randomBytes(12).toString("hex")}`, timestamp: now });
      if (signing === "stale") sig = signer({ payload, secret: wh.secret, timestamp: now - (tolerance ?? 300) - 600 });
      if (signing === "tampered") {
        sig = signer({ payload, secret: wh.secret, timestamp: now });
        sent = event && typeof event === "object" && !Array.isArray(event) ? JSON.stringify({ ...event, tampered: true }) : `${payload} `;
      }
      const url = opts.baseUrl ? new URL(target.pathname + target.search, opts.baseUrl).toString() : target.toString();
      return { method: "POST", url, headers: { "content-type": "application/json", ...wh.headers, ...sig }, body: sent };
    },
    send: (req, timeoutMs) => transport(req, timeoutMs ?? config.timeoutMs ?? 10_000),
    count: (runId) => readCount(counter, { runId, operation: wh.id, vars: {} }, config.settleMs, config.timeoutMs),
    async readState(runId) {
      if (!wh.outOfOrder) throw new Error("no outOfOrder.state configured");
      return readValue(wh.outOfOrder.state, { runId, operation: wh.id, vars: {} }, config.timeoutMs);
    },
  };
}
