// Shared types: the user's config, what a check observes, and the grades.

/** Where the idempotency key travels: a header, or a field in the JSON body (dot path). */
export type KeyLocation = { in: "header"; name: string } | { in: "body"; path: string };

export interface UserAuth {
  /** Headers that authenticate this user, for example { Authorization: "Bearer ..." }. */
  headers?: Record<string, string>;
}

export interface CountContext {
  /** The run id placed in this case's requests wherever the example body says {runId}. */
  runId: string;
  /** The operation being checked. */
  operation: string;
  /** Values from the setup hook for this case and user (empty without setup). */
  vars: Record<string, string>;
}

/** What a setup function gets: the case, the user, and a way to send requests. */
export interface SetupContext {
  runId: string;
  operation: string;
  /** The user this setup is for (a key of config.users), if any users are configured. */
  user?: string;
  /** That user's auth headers. */
  userHeaders: Record<string, string>;
  baseUrl: string;
  /** Sends a request through the tool's transport (Playwright's, in the fixture). */
  send: (req: { method: string; path: string; headers?: Record<string, string>; body?: unknown }) => Promise<{ status: number; headers: Record<string, string>; body: unknown }>;
}

/**
 * Runs before each case (and once per user in a case) and returns values such as a cart id
 * and token. They fill {name} placeholders in the operation's path, headers and body, and in
 * the counter's URL and headers. See docs/decisions/009-setup-hook.md.
 */
export type SetupHook =
  | {
      /** Default POST. */
      method?: string;
      /** Joined to baseUrl. May contain {runId}. */
      path: string;
      body?: unknown;
      /** Sent with the user's auth headers. */
      headers?: Record<string, string>;
      /** Value name to dot path in the JSON reply, for example { cartId: "id", cartToken: "token" }. */
      extract: Record<string, string>;
    }
  | ((ctx: SetupContext) => Record<string, string> | Promise<Record<string, string>>);

/**
 * The oracle: how to count the side effect of one case. Either a URL that returns a count
 * (with {runId} filled in) or a function. See docs/decisions/003-counting-side-effects.md.
 */
export type Counter =
  | { url: string; path?: string; headers?: Record<string, string> }
  | { count: (ctx: CountContext) => number | Promise<number> };

/** What the count means, which decides the duplicate type an extra one is reported as. */
export type Effect = "charge" | "hold" | "record";

export interface OperationConfig {
  /** A name for the report; also an OpenAPI operationId when a spec is given. */
  id: string;
  /** HTTP method and path. Optional when the spec has this operationId. */
  method?: string;
  path?: string;
  /** Example JSON body. Strings may contain {runId}, which every case fills with its own run id. */
  body?: unknown;
  /** Extra headers sent with every request of this operation. */
  headers?: Record<string, string>;
  /** Default: header Idempotency-Key. */
  key?: KeyLocation;
  /** Dot paths in the reply body that may differ on a replay (for example "meta.request_id"). */
  changingFields?: string[];
  /** Body for C2. A value, or a function of the filled first body. Default: change one field. */
  differentBody?: unknown | ((first: unknown) => unknown);
  /** Default "charge": an extra one is reported as D1 (money taken twice). */
  effect?: Effect;
  /** Overrides the run-wide counter for this operation. */
  counter?: Counter;
  /** Runs before each case; overrides the run-wide setup. */
  setup?: SetupHook;
  /** A second, independent counter (for example a database query) read next to the counter. */
  crossCheck?: Counter;
  /** C3: how many requests to send at once (default 5). */
  parallel?: number;
  /** C5: how long the proxy holds the first reply (default 300 ms). */
  holdMs?: number;
  /** C5: when the retry is sent, after the first request (default 20 ms). */
  overlapDelayMs?: number;
  /** C6: the API documents the key as required, so "duplicates allowed" is Unsafe. */
  requireKey?: boolean;
  /** C8: the key's stated time-to-live in ms. C8 runs only when asked for. */
  keyTtlMs?: number;
  /** C8: how far before and after the time-to-live to probe (default 20% of it, at least 50 ms). */
  expiryMarginMs?: number;
}

/** Reads a value (any JSON) for a case: a URL with {runId} and a JSON path, or a function. */
export type ValueReader =
  | { url: string; path?: string; headers?: Record<string, string> }
  | { read: (ctx: CountContext) => unknown | Promise<unknown> };

export interface SignInput {
  /** The exact body that will be sent. */
  payload: string;
  secret: string;
  /** Unix time in seconds. */
  timestamp: number;
}
/** Returns the headers that sign a delivery. */
export type Signer = (input: SignInput) => Record<string, string>;

export interface WebhookConfig {
  /** A name for the report. */
  id: string;
  /** The handler's URL: absolute, or a path joined to baseUrl. */
  url: string;
  /** The endpoint's signing secret. Use a test secret. */
  secret: string;
  /** "stripe" (default): Stripe-Signature with t= and v1= HMAC-SHA256. Or your own function. */
  signer?: "stripe" | Signer;
  /**
   * Seconds a signature stays valid. Default 300 for "stripe"; off for a custom signer. When set,
   * W3 also sends a correctly signed delivery with an old timestamp, which must be refused.
   */
  toleranceSec?: number;
  /** Example event (JSON). Strings may contain {runId} and {eventId}; each delivery fills them. */
  event: unknown;
  /** Extra headers sent with every delivery. */
  headers?: Record<string, string>;
  /** Counts the side effect of one case. Defaults to the config's counter. */
  counter?: Counter;
  /** What the count means. Default "record" (an extra one is D3). */
  effect?: Effect;
  /** W2: events in their real order; W2 delivers them in reverse and reads the final state. */
  outOfOrder?: { events: unknown[]; state: ValueReader; expected: unknown };
  /** W4: how long the sender waits before it gives up and retries (default 500 ms). */
  deliveryTimeoutMs?: number;
}

export interface Config {
  baseUrl: string;
  /** API operations to check with C1-C8. A config needs operations, webhooks or both. */
  operations?: OperationConfig[];
  /** Webhook handlers to check with W1-W4. */
  webhooks?: WebhookConfig[];
  counter?: Counter;
  /** Runs before each case of every operation that has no setup of its own. */
  setup?: SetupHook;
  /**
   * A second, independent counter read next to `counter` for every case. Grades come from
   * `counter`; when the two disagree, the reason says so first. See decision 010.
   */
  crossCheck?: Counter;
  /** Named users. The first one is used unless a check needs two. */
  users?: Record<string, UserAuth>;
  /** Wait before the second count read, in ms (default 250). */
  settleMs?: number;
  /** Per-request timeout, in ms (default 10000). */
  timeoutMs?: number;
  /** Path to an OpenAPI file, to look up method and path by operationId. */
  spec?: string;
  /** Checks to run when none are named on the command line (default C1-C7; C8 is opt-in). */
  checks?: CheckId[];
  /** Turn "Allowed by the draft but risky" into Unsafe (same as --strict). */
  strict?: boolean;
  /** Do not fail a run in which nothing could be graded (same as --allow-untestable). See decision 011. */
  allowUntestable?: boolean;
}

export type CheckId = "C1" | "C2" | "C3" | "C4" | "C5" | "C6" | "C7" | "C8" | "W1" | "W2" | "W3" | "W4";
export const CHECK_NAMES: Record<CheckId, string> = {
  C1: "Replay: same key, same body",
  C2: "Key reused with a different body",
  C3: "Parallel requests with one key",
  C4: "Lost reply, then a retry",
  C5: "Retry overlaps a slow reply",
  C6: "No key sent",
  C7: "Same key from two users",
  C8: "Key expiry",
  W1: "Same event delivered twice",
  W2: "Events out of order",
  W3: "Bad or missing signature",
  W4: "Retry after the handler timed out",
};
/** Checks that run only when asked for by name (slow). */
export const OPT_IN_CHECKS: CheckId[] = ["C8"];

export interface Duplicates {
  D1: number;
  D2: number;
  D3: number;
  D4: number;
  D5: number;
}

export interface SentSummary {
  label: string;
  status: number;
  ms: number;
}

/** What one case of one check saw. Checks only observe; grade.ts decides. */
export interface Observation {
  check: CheckId;
  operation: string;
  /** Whether this case sent an idempotency key. */
  keyed: boolean;
  runId: string;
  requests: SentSummary[];
  /** Side effects the counter saw, and how many were intended. */
  count?: number;
  intended: number;
  /** For keyed replays: whether the retry's answer differed from the first (D5). */
  differentAnswer?: boolean;
  diffs?: string[];
  /** True when this case shows the rule broken. */
  failed: boolean;
  /** A failure that only informs (C6 "duplicates allowed"): graded Safe only with a key, not Unsafe. */
  informational?: boolean;
  /** Set when the case shows something the draft allows but that is risky (a warning). */
  risky?: string;
  /** Set when the counter and the cross-check counter disagreed in this case. */
  counterDisagreement?: string;
  /** Set when the case could not run, with the reason. */
  notTestable?: string;
  dup: Duplicates;
  /** Plain sentences for the report. */
  notes: string[];
}

/**
 * "Allowed by the draft but risky" is a warning: the server did something the IETF draft
 * permits but that can mislead a caller. It fails only with --strict. See decision 007.
 */
export type Grade = "Safe" | "Safe only with a key" | "Allowed by the draft but risky" | "Unsafe" | "Not testable";
export const RISKY: Grade = "Allowed by the draft but risky";

export interface GradeRow {
  operation: string;
  check: CheckId;
  grade: Grade;
  /** One-line reason shown next to the grade. */
  reason: string;
  dup: Duplicates;
  observations: Observation[];
}

export interface Report {
  startedAt: string;
  finishedAt: string;
  baseUrl: string;
  /** Whether warnings were turned into failures. */
  strict: boolean;
  rows: GradeRow[];
}
