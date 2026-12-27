import { randomUUID } from "node:crypto";
import { ReferenceServer, type ReferenceServerOptions } from "../reference-server/server.js";
import type { Config, OperationConfig } from "../src/core/types.js";

export interface Res { status: number; headers: Headers; body: any }

export async function post(base: string, opts: { user?: string | null; key?: string; keyHeader?: string; body: unknown }): Promise<Res> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.user !== null) headers.authorization = `Bearer ${opts.user ?? "alice"}`;
  if (opts.key) headers[opts.keyHeader ?? "Idempotency-Key"] = opts.key;
  const r = await fetch(`${base}/payments`, { method: "POST", headers, body: JSON.stringify(opts.body) });
  return { status: r.status, headers: r.headers, body: await r.json() };
}

export async function count(base: string, reference: string): Promise<number> {
  const r = await fetch(`${base}/admin/payments?reference=${encodeURIComponent(reference)}`);
  return ((await r.json()) as { count: number }).count;
}

export const payment = (reference = randomUUID(), amount = 500) => ({ amount, currency: "usd", reference });

/** Start a reference server, run fn, always stop it. */
export async function withServer<T>(opts: ReferenceServerOptions, fn: (base: string, s: ReferenceServer) => Promise<T>): Promise<T> {
  const s = new ReferenceServer(opts);
  const base = await s.start();
  try {
    return await fn(base, s);
  } finally {
    await s.stop();
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Config for the reference server in cart mode: a declarative setup creates a cart per case and user. */
export function cartConfig(base: string, op: Partial<OperationConfig> = {}): Config {
  return {
    baseUrl: base,
    settleMs: 10,
    users: { alice: { headers: { Authorization: "Bearer alice" } }, bob: { headers: { Authorization: "Bearer bob" } } },
    setup: { method: "POST", path: "/carts", body: {}, extract: { cartId: "id", cartToken: "token" } },
    counter: { url: `${base}/admin/payments?cart={cartId}`, path: "count" },
    operations: [{
      id: "cartPayment", method: "POST", path: "/carts/{cartId}/payments",
      headers: { "X-Cart-Token": "{cartToken}" },
      body: { amount: 500, currency: "usd" }, // no {runId}: each case has its own cart
      holdMs: 200, ...op,
    }],
  };
}
