import { randomUUID } from "node:crypto";
import { ReferenceServer, type ReferenceServerOptions } from "../reference-server/server.js";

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
