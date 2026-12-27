// Pieces the checks share.
import type { CheckContext } from "../context.js";
import { noDuplicates } from "../duplicates.js";
import type { Reply } from "../request.js";
import { SetupError } from "../setup.js";
import type { CheckId, Observation } from "../types.js";

export function newObservation(check: CheckId, ctx: CheckContext, keyed: boolean, runId: string): Observation {
  return { check, operation: ctx.op.id, keyed, runId, requests: [], intended: 1, failed: false, dup: noDuplicates(), notes: [] };
}

export const NO_EFFECT = (status: number) =>
  `the counter saw no side effect after a ${status} reply; check the count hook and that {runId} is in the body`;

/** A fetch that failed at the network level (connection closed, timeout) instead of replying. */
export function networkError(e: unknown): string {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  return err.cause?.code ?? err.cause?.message ?? err.message;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const statusList = (rs: Reply[]) => rs.map((r) => r.status).join(", ");

/** Why a case could not run: a failed setup, or a request or count that failed. */
export function caseFailure(e: unknown, tag?: string): string {
  const msg = (e as Error).message;
  if (e instanceof SetupError) return `setup failed${tag ? ` ${tag}` : ""}: ${msg}`;
  return `request or count failed${tag ? ` ${tag}` : ""}: ${msg}`;
}
