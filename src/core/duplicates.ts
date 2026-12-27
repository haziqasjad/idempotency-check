// The five duplicate types, ported from the exactly-once proof of concept:
//   D1 money taken twice, D2 two holds, D3 extra records with no extra money,
//   D4 repeat success events, D5 a different answer on the retry (from replies, not counts).
import type { Duplicates, Effect } from "./types.js";

export const DNAMES: Record<keyof Duplicates, string> = {
  D1: "Money taken twice",
  D2: "Two holds",
  D3: "Extra records, no extra money",
  D4: "Repeat success events",
  D5: "Different answer on retry",
};
export const DTYPES = Object.keys(DNAMES) as (keyof Duplicates)[];

export const noDuplicates = (): Duplicates => ({ D1: 0, D2: 0, D3: 0, D4: 0, D5: 0 });

/** Detailed counts from a provider ledger (same shape as the POC; for the planned MCP adapter). */
export interface RawCounts {
  paymentIntents: number;
  succeededCharges: number;
  uncapturedHolds: number;
  refunds: number;
  chargeSucceededEvents: number;
  refundEvents: number;
}

export type Kind = "charge" | "hold" | "refund";

/** From a provider ledger's detailed counts (unchanged from the POC). */
export function duplicatesFromLedger(raw: RawCounts, kind: Kind, intended: number, differentAnswer: boolean): Duplicates {
  const extra = (n: number) => Math.max(0, n - intended);
  if (kind === "refund") {
    return { D1: extra(raw.refunds), D2: 0, D3: 0, D4: Math.max(0, raw.refundEvents - raw.refunds), D5: differentAnswer ? 1 : 0 };
  }
  const moneyRecords = kind === "charge" ? raw.succeededCharges : raw.uncapturedHolds;
  return {
    D1: kind === "charge" ? extra(raw.succeededCharges) : 0,
    D2: kind === "hold" ? extra(raw.uncapturedHolds) : 0,
    D3: Math.max(0, raw.paymentIntents - Math.max(intended, moneyRecords)),
    D4: kind === "charge" ? Math.max(0, raw.chargeSucceededEvents - raw.succeededCharges) : 0,
    D5: differentAnswer ? 1 : 0,
  };
}

/** From a single count, as the HTTP checks get from the user's counter. */
export function duplicatesFromCount(count: number, effect: Effect, intended: number, differentAnswer: boolean): Duplicates {
  const extra = Math.max(0, count - intended);
  return {
    D1: effect === "charge" ? extra : 0,
    D2: effect === "hold" ? extra : 0,
    D3: effect === "record" ? extra : 0,
    D4: 0,
    D5: differentAnswer ? 1 : 0,
  };
}

export const anyDuplicate = (d: Duplicates) => DTYPES.some((k) => d[k] > 0);

export function addDuplicates(a: Duplicates, b: Duplicates): Duplicates {
  return { D1: a.D1 + b.D1, D2: a.D2 + b.D2, D3: a.D3 + b.D3, D4: a.D4 + b.D4, D5: a.D5 + b.D5 };
}

export function describeDuplicates(d: Duplicates): string {
  return DTYPES.filter((k) => d[k] > 0).map((k) => `${k} ${DNAMES[k].toLowerCase()} x${d[k]}`).join(", ");
}
