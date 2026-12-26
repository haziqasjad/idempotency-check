// Decide whether a replayed reply is "the same answer" as the first: equal status and equal
// JSON body, leaving out the fields the user marks as changing. Headers are not compared.
// See docs/decisions/005-key-location-and-same-answer.md.
import type { Reply } from "./request.js";

export interface Comparison {
  same: boolean;
  /** Human-readable differences, for example "body.id: "pay_1" vs "pay_2"". */
  diffs: string[];
}

export function compareReplies(a: Reply, b: Reply, changingFields: string[] = []): Comparison {
  const diffs: string[] = [];
  if (a.status !== b.status) diffs.push(`status: ${a.status} vs ${b.status}`);
  const ignore = new Set(changingFields);
  diffValues(a.body, b.body, "", ignore, diffs);
  return { same: diffs.length === 0, diffs };
}

function diffValues(a: unknown, b: unknown, path: string, ignore: Set<string>, out: string[]) {
  if (path && ignore.has(path)) return;
  const label = path ? `body.${path}` : "body";
  if (a === b) return;
  const bothObjects = a !== null && b !== null && typeof a === "object" && typeof b === "object";
  if (!bothObjects || Array.isArray(a) !== Array.isArray(b)) {
    out.push(`${label}: ${show(a)} vs ${show(b)}`);
    return;
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  for (const k of keys) diffValues(ao[k], bo[k], path ? `${path}.${k}` : k, ignore, out);
}

function show(v: unknown): string {
  const s = v === undefined ? "missing" : JSON.stringify(v);
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}
