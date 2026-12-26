// Put the idempotency key where the API expects it: a header or a body field.
import { randomUUID } from "node:crypto";
import { setPath } from "./template.js";
import type { KeyLocation } from "./types.js";

export const DEFAULT_KEY: KeyLocation = { in: "header", name: "Idempotency-Key" };

/** A fresh key. UUIDs, as draft-09 section 2.2 recommends. */
export const newKey = () => randomUUID();

/** Return headers and body with the key applied. With key undefined, nothing is added. */
export function applyKey(
  loc: KeyLocation,
  key: string | undefined,
  headers: Record<string, string>,
  body: unknown,
): { headers: Record<string, string>; body: unknown } {
  if (key === undefined) return { headers, body };
  if (loc.in === "header") return { headers: { ...headers, [loc.name]: key }, body };
  return { headers, body: setPath(body, loc.path, key) };
}

export function describeKey(loc: KeyLocation): string {
  return loc.in === "header" ? `header ${loc.name}` : `body field ${loc.path}`;
}
