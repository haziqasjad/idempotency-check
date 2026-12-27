// A small payments API that follows the Idempotency-Key rules, used as the checker's own
// self-test. The "safe" variant follows the rules; each "unsafe-*" variant has one planted
// bug that a matching check must catch, and behaves like "safe" in every other way.
//
// Ported from the fake provider in the exactly-once proof of concept (Stripe-style rules:
// replay, refuse a different body, conflict while in progress), moved from form bodies to
// JSON and to the status codes of the IETF draft (draft-ietf-httpapi-idempotency-key-header-09,
// section 2.7): 400 missing key, 422 key reused with a different body, 409 still in progress.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash, randomBytes } from "node:crypto";

export const VARIANTS = [
  "safe",
  "keyed",
  "unsafe-new-key",
  "unsafe-no-lock",
  "unsafe-no-scope",
  "unsafe-wrong-replay",
  "unsafe-no-fingerprint",
] as const;
export type Variant = (typeof VARIANTS)[number];

/** What each variant does wrong (the planted bug), and which check is meant to catch it. */
export const PLANTED: Record<Variant, { bug: string; caughtBy: string[] }> = {
  safe: { bug: "None. Key required, first answer replayed, different body refused, conflict while in progress, keys scoped per user, keys expire.", caughtBy: [] },
  keyed: { bug: "None, but the key is optional: a request without one is always a new payment.", caughtBy: ["C1 and C4 (grade: Safe only with a key)", "C6 (duplicates allowed; Unsafe with requireKey)"] },
  "unsafe-new-key": { bug: "Ignores the client's key, so every request is a new payment.", caughtBy: ["C1", "C2", "C3", "C4", "C5"] },
  "unsafe-no-lock": { bug: "Saves the key only after the payment is made, so parallel or overlapping requests with one key all go through.", caughtBy: ["C3", "C5"] },
  "unsafe-no-scope": { bug: "Keys are shared by all users, so one user can be sent another user's reply.", caughtBy: ["C7"] },
  "unsafe-wrong-replay": { bug: "Makes one payment, but answers the retry with a different payment id.", caughtBy: ["C1", "C4"] },
  "unsafe-no-fingerprint": { bug: "Replays the first answer when the same key comes with a different body, instead of refusing it.", caughtBy: ["C2 (warning: Allowed by the draft but risky; Unsafe with --strict)"] },
};

export interface ReferenceServerOptions {
  variant?: Variant;
  /** Delay before a payment is answered, in ms. Makes overlap and races reproducible. */
  latencyMs?: number;
  /** Where the key is read from: a header (default) or a top-level body field. */
  keyIn?: "header" | "body";
  /** Header name (default Idempotency-Key) or body field name (default payment_id). */
  keyName?: string;
  /** How long a key is remembered, in ms (default 24 hours, as in Spree's docs). */
  ttlMs?: number;
  /**
   * Cart mode, shaped like Spree's Store API: POST /carts returns { id, token }, payments live
   * at POST /carts/:id/payments and need the X-Cart-Token header, and keys are scoped to the
   * cart token instead of the user. Exercises the checker's setup hook (decision 009).
   */
  carts?: boolean;
}

export interface Payment {
  id: string;
  object: "payment";
  user: string;
  amount: number;
  currency: string;
  reference: string | null;
  /** The cart the payment belongs to (cart mode only). */
  cart: string | null;
  status: "succeeded";
  created: string;
}

interface IdemEntry {
  fingerprint: string;
  inFlight: boolean;
  expiresAt: number;
  status?: number;
  body?: unknown;
}

const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString("hex")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ReferenceServer {
  readonly variant: Variant;
  private server?: Server;
  private readonly payments: Payment[] = [];
  private readonly idem = new Map<string, IdemEntry>();
  private readonly cartTokens = new Map<string, { token: string; user: string }>();
  private readonly opts: Required<ReferenceServerOptions>;
  url = "";

  constructor(opts: ReferenceServerOptions = {}) {
    const keyIn = opts.keyIn ?? "header";
    this.opts = {
      variant: opts.variant ?? "safe",
      latencyMs: opts.latencyMs ?? 0,
      keyIn,
      keyName: opts.keyName ?? (keyIn === "header" ? "Idempotency-Key" : "payment_id"),
      ttlMs: opts.ttlMs ?? 24 * 60 * 60 * 1000,
      carts: opts.carts ?? false,
    };
    if (!VARIANTS.includes(this.opts.variant)) throw new Error(`unknown variant ${this.opts.variant}`);
    this.variant = this.opts.variant;
  }

  async start(port = 0, host = "127.0.0.1"): Promise<string> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e: unknown) => {
        if (!res.headersSent) problem(res, 500, "Internal error", String(e));
      });
    });
    await new Promise<void>((r) => this.server!.listen(port, host, r));
    const addr = this.server.address();
    if (!addr || typeof addr === "string") throw new Error("no address");
    this.url = `http://${host}:${addr.port}`;
    return this.url;
  }

  async stop(): Promise<void> {
    const s = this.server;
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }

  /** All payments made so far (for tests). */
  allPayments(): readonly Payment[] {
    return this.payments;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://x");
    const raw = await readBody(req);

    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true, variant: this.variant });
    // The count endpoint the checker's oracle reads. No auth: this is a local test server.
    if (req.method === "GET" && url.pathname === "/admin/payments") {
      const ref = url.searchParams.get("reference");
      const cart = url.searchParams.get("cart");
      const data = this.payments.filter((p) => (ref === null || p.reference === ref) && (cart === null || p.cart === cart));
      return json(res, 200, { count: data.length, data });
    }

    const auth = req.headers.authorization ?? "";
    const user = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const cartPath = url.pathname.match(/^\/carts\/([^/]+)\/payments$/);
    let cartId: string | null = null;
    if (this.opts.carts) {
      if (url.pathname === "/carts" && req.method === "POST") {
        if (!user) return problem(res, 401, "Missing bearer token");
        const id = newId("cart");
        const token = randomBytes(12).toString("hex");
        this.cartTokens.set(id, { token, user });
        return json(res, 201, { id, token });
      }
      if (!cartPath) return problem(res, 404, "Not found");
      const cart = this.cartTokens.get(cartPath[1]!);
      if (!cart) return problem(res, 404, "Cart not found");
      if (req.headers["x-cart-token"] !== cart.token) return problem(res, 403, "Wrong or missing X-Cart-Token");
      cartId = cartPath[1]!;
    } else if (url.pathname !== "/payments") {
      return problem(res, 404, "Not found");
    }
    if (req.method !== "POST") return problem(res, 405, "Method not allowed");
    if (!user) return problem(res, 401, "Missing bearer token");

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      body = parsed as Record<string, unknown>;
    } catch {
      return problem(res, 400, "Body must be a JSON object");
    }

    const key = this.readKey(req, body);
    const v = this.variant;

    if (key === undefined || v === "unsafe-new-key") {
      // draft-09 2.7: a resource that requires the key SHOULD answer 400 when it is missing.
      if (key === undefined && v !== "keyed" && v !== "unsafe-new-key") {
        return problem(res, 400, "Idempotency-Key is missing", `Send an ${this.opts.keyName} with this request.`, "idempotency_key_missing");
      }
      const [status, out] = await this.pay(user, body, cartId);
      return json(res, status, out);
    }

    // Keys are scoped to the caller: the user, or in cart mode the cart (as in Spree).
    const caller = cartId ? `cart:${cartId}` : user;
    const scope = v === "unsafe-no-scope" ? key : `${caller}\n${key}`;
    const fingerprint = this.fingerprint(body);
    const prior = this.lookup(scope);

    if (prior) {
      if (prior.fingerprint !== fingerprint && v !== "unsafe-no-fingerprint") {
        return problem(res, 422, "Idempotency-Key is already used", "This key was first used with a different request body.", "idempotency_key_reused");
      }
      if (prior.inFlight) {
        res.setHeader("retry-after", "1");
        return problem(res, 409, "A request is outstanding for this Idempotency-Key", undefined, "idempotency_key_in_progress");
      }
      res.setHeader("idempotent-replayed", "true");
      let replay = prior.body;
      if (v === "unsafe-wrong-replay" && replay && typeof replay === "object") replay = { ...replay, id: newId("pay") };
      return json(res, prior.status!, replay);
    }

    const expiresAt = Date.now() + this.opts.ttlMs;
    if (v !== "unsafe-no-lock") this.idem.set(scope, { fingerprint, inFlight: true, expiresAt });
    const [status, out] = await this.pay(user, body, cartId);
    this.idem.set(scope, { fingerprint, inFlight: false, expiresAt, status, body: out });
    return json(res, status, out);
  }

  private readKey(req: IncomingMessage, body: Record<string, unknown>): string | undefined {
    if (this.opts.keyIn === "header") {
      const h = req.headers[this.opts.keyName.toLowerCase()];
      const k = Array.isArray(h) ? h[0] : h;
      return k ? k : undefined;
    }
    const k = body[this.opts.keyName];
    return typeof k === "string" && k ? k : undefined;
  }

  /** Hash of the body, leaving out the key itself when it travels in the body. */
  private fingerprint(body: Record<string, unknown>): string {
    const rest = { ...body };
    if (this.opts.keyIn === "body") delete rest[this.opts.keyName];
    return createHash("sha256").update(stableStringify(rest)).digest("hex");
  }

  private lookup(scope: string): IdemEntry | undefined {
    const e = this.idem.get(scope);
    if (e && e.expiresAt <= Date.now()) {
      this.idem.delete(scope);
      return undefined;
    }
    return e;
  }

  private async pay(user: string, body: Record<string, unknown>, cart: string | null = null): Promise<[number, unknown]> {
    await sleep(this.opts.latencyMs);
    const { amount, currency, reference } = body;
    if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
      return [400, problemBody(400, "amount must be a positive integer")];
    }
    if (typeof currency !== "string" || !/^[a-z]{3}$/i.test(currency)) {
      return [400, problemBody(400, "currency must be a three-letter code")];
    }
    const p: Payment = {
      id: newId("pay"),
      object: "payment",
      user,
      amount,
      currency: currency.toLowerCase(),
      reference: typeof reference === "string" ? reference : null,
      cart,
      status: "succeeded",
      created: new Date().toISOString(),
    };
    this.payments.push(p);
    return [201, p];
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let b = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => (b += c));
    req.on("end", () => resolve(b));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function problemBody(status: number, title: string, detail?: string, code?: string) {
  return { type: "about:blank", status, title, ...(detail ? { detail } : {}), ...(code ? { code } : {}) };
}

function problem(res: ServerResponse, status: number, title: string, detail?: string, code?: string) {
  res.writeHead(status, { "content-type": "application/problem+json" });
  res.end(JSON.stringify(problemBody(status, title, detail, code)));
}

/** JSON with object keys sorted at every level, so equal bodies hash the same. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}
