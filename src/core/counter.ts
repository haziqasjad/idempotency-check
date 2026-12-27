// The oracle. Counts one case's side effects through the user's hook (a count URL or a
// function), never from the API's own replies. Reads twice after a short wait so late writes
// are seen, as in the exactly-once proof of concept. See docs/decisions/003.
import { fill, getPath } from "./template.js";
import type { Counter, CountContext, ValueReader } from "./types.js";

export interface CountResult {
  count: number;
  reads: number[];
  /** False when the two reads differed (the count was still changing). */
  stable: boolean;
}

export class CounterError extends Error {}

async function readOnce(counter: Counter, ctx: CountContext, timeoutMs: number): Promise<number> {
  if ("count" in counter) {
    const n = await counter.count(ctx);
    if (typeof n !== "number" || !Number.isFinite(n)) throw new CounterError(`count function returned ${JSON.stringify(n)}, not a number`);
    return n;
  }
  const raw = { ...(ctx.vars ?? {}), runId: ctx.runId, operation: ctx.operation };
  const url = fill(counter.url, Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, encodeURIComponent(v)])));
  const res = await fetch(url, { headers: { accept: "application/json", ...fill(counter.headers, raw) }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new CounterError(`count URL answered ${res.status}`);
  const body: unknown = await res.json();
  const path = counter.path ?? "count";
  const n = getPath(body, path);
  if (typeof n !== "number") throw new CounterError(`count URL reply has no number at "${path}"`);
  return n;
}

export async function readCount(counter: Counter, ctx: CountContext, settleMs = 250, timeoutMs = 10_000): Promise<CountResult> {
  const first = await readOnce(counter, ctx, timeoutMs);
  await new Promise((r) => setTimeout(r, settleMs));
  const second = await readOnce(counter, ctx, timeoutMs);
  return { count: second, reads: [first, second], stable: first === second };
}

/** Read any JSON value through a ValueReader (used by W2 for the final state). */
export async function readValue(reader: ValueReader, ctx: CountContext, timeoutMs = 10_000): Promise<unknown> {
  if ("read" in reader) return reader.read(ctx);
  const raw = { ...(ctx.vars ?? {}), runId: ctx.runId, operation: ctx.operation };
  const url = fill(reader.url, Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, encodeURIComponent(v)])));
  const res = await fetch(url, { headers: { accept: "application/json", ...fill(reader.headers, raw) }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new CounterError(`state URL answered ${res.status}`);
  const body: unknown = await res.json();
  return reader.path ? getPath(body, reader.path) : body;
}
