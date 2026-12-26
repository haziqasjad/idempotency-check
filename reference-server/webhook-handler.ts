// A small webhook handler for a shop, used as the webhook checks' self-test. It receives
// Stripe-style signed events and fulfils orders:
//   payment_intent.succeeded  creates the order (state "paid"): the side effect being counted
//   charge.refunded           marks the order "refunded"
// The "safe" variant follows the usual rules for webhook handlers; each "unsafe-*" variant has
// one planted bug and is otherwise the same.
// Signature scheme (Stripe's documented one): header Stripe-Signature: t=<unix seconds>,v1=<hex
// HMAC-SHA256 of "<t>.<raw body>" with the endpoint secret>, accepted within 300 seconds.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";

export const WEBHOOK_VARIANTS = [
  "safe",
  "unsafe-no-dedupe",
  "unsafe-late-dedupe",
  "unsafe-no-verify",
  "unsafe-stale-ok",
  "unsafe-order",
] as const;
export type WebhookVariant = (typeof WEBHOOK_VARIANTS)[number];

export const WEBHOOK_PLANTED: Record<WebhookVariant, { bug: string; caughtBy: string[] }> = {
  safe: { bug: "None. Checks the signature and its age, handles each event id once (marked before the work starts), and asks for a retry when a refund arrives before its order.", caughtBy: [] },
  "unsafe-no-dedupe": { bug: "Does not remember event ids, so a redelivered event fulfils the order again.", caughtBy: ["W1", "W4"] },
  "unsafe-late-dedupe": { bug: "Remembers an event id only after the work is done, so a retry that arrives while the first delivery is still being handled fulfils the order again.", caughtBy: ["W4"] },
  "unsafe-no-verify": { bug: "Does not check the signature at all.", caughtBy: ["W3"] },
  "unsafe-stale-ok": { bug: "Checks the signature but not its age, so an old event can be replayed.", caughtBy: ["W3 (stale timestamp)"] },
  "unsafe-order": { bug: "A refund that arrives before its order creates the order as refunded, and the late success event then overwrites it to paid.", caughtBy: ["W2"] },
};

export interface WebhookHandlerOptions {
  variant?: WebhookVariant;
  secret?: string;
  /** Time spent handling each event, in ms. Makes a retry overlap a slow delivery. */
  latencyMs?: number;
  toleranceSec?: number;
}

interface Order { reference: string; payment: string; state: "paid" | "refunded"; fulfilments: number }
interface StripeEvent { id?: string; type?: string; data?: { object?: { id?: string; payment_intent?: string; metadata?: { reference?: string } } } }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function stripeSignatureValid(header: string | undefined, raw: string, secret: string, toleranceSec: number | undefined): { ok: boolean; why?: string } {
  if (!header) return { ok: false, why: "missing signature" };
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) return { ok: false, why: "malformed signature" };
  const want = createHmac("sha256", secret).update(`${t}.${raw}`).digest();
  const got = Buffer.from(parts.v1, "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { ok: false, why: "signature does not match" };
  if (toleranceSec !== undefined && Math.abs(Date.now() / 1000 - t) > toleranceSec) return { ok: false, why: "timestamp too old" };
  return { ok: true };
}

export class WebhookHandler {
  readonly variant: WebhookVariant;
  private server?: Server;
  private readonly orders = new Map<string, Order>();
  private readonly seen = new Set<string>();
  private readonly opts: Required<WebhookHandlerOptions>;
  url = "";

  constructor(opts: WebhookHandlerOptions = {}) {
    this.opts = { variant: opts.variant ?? "safe", secret: opts.secret ?? "whsec_test_reference", latencyMs: opts.latencyMs ?? 0, toleranceSec: opts.toleranceSec ?? 300 };
    if (!WEBHOOK_VARIANTS.includes(this.opts.variant)) throw new Error(`unknown variant ${this.opts.variant}`);
    this.variant = this.opts.variant;
  }

  get secret() {
    return this.opts.secret;
  }

  async start(port = 0, host = "127.0.0.1"): Promise<string> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e: unknown) => {
        if (!res.headersSent) json(res, 500, { error: String(e) });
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

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://x");
    const raw = await new Promise<string>((resolve, reject) => {
      let b = "";
      req.setEncoding("utf8");
      req.on("data", (c: string) => (b += c));
      req.on("end", () => resolve(b));
      req.on("error", reject);
    });

    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true, variant: this.variant });
    // The oracle: how many times the order was fulfilled, and its state.
    if (req.method === "GET" && url.pathname === "/admin/orders") {
      const o = this.orders.get(url.searchParams.get("reference") ?? "");
      return json(res, 200, { count: o?.fulfilments ?? 0, state: o?.state ?? null });
    }
    if (req.method !== "POST" || url.pathname !== "/webhooks") return json(res, 404, { error: "not found" });

    const v = this.variant;
    if (v !== "unsafe-no-verify") {
      const header = req.headers["stripe-signature"];
      const check = stripeSignatureValid(Array.isArray(header) ? header[0] : header, raw, this.opts.secret, v === "unsafe-stale-ok" ? undefined : this.opts.toleranceSec);
      if (!check.ok) return json(res, 400, { error: check.why });
    }

    let event: StripeEvent;
    try {
      event = JSON.parse(raw) as StripeEvent;
    } catch {
      return json(res, 400, { error: "body is not JSON" });
    }
    const id = event.id ?? "";
    const dedupe = v !== "unsafe-no-dedupe";
    if (dedupe && this.seen.has(id)) return json(res, 200, { received: true, duplicate: true });
    if (dedupe && v !== "unsafe-late-dedupe") this.seen.add(id); // marked before the work starts

    await sleep(this.opts.latencyMs);
    const obj = event.data?.object ?? {};
    const reference = obj.metadata?.reference ?? "";
    let status = 200;
    let body: unknown = { received: true };

    if (event.type === "payment_intent.succeeded") {
      const existing = this.orders.get(reference);
      if (!existing) {
        this.orders.set(reference, { reference, payment: obj.id ?? "", state: "paid", fulfilments: 1 });
      } else if (v === "unsafe-order") {
        // Planted bug: overwrites the refund that arrived first.
        existing.state = "paid";
        existing.fulfilments = Math.max(existing.fulfilments, 1);
      } else {
        // Reached only when an event got past the dedupe: the order is fulfilled again.
        existing.fulfilments += 1;
      }
    } else if (event.type === "charge.refunded") {
      const existing = this.orders.get(reference);
      if (existing) existing.state = "refunded";
      else if (v === "unsafe-order") this.orders.set(reference, { reference, payment: obj.payment_intent ?? "", state: "refunded", fulfilments: 0 });
      else {
        // The order does not exist yet: ask the sender to retry later.
        status = 409;
        body = { error: "order not found yet; retry later" };
        if (dedupe) this.seen.delete(id); // the retry must be handled
      }
    }
    if (v === "unsafe-late-dedupe" && status === 200) this.seen.add(id);
    return json(res, status, body);
  }
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
