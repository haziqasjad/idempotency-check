// Local HTTP fault proxy (decision 004). It forwards a request to the real server, waits until
// the server's whole reply has arrived (so the side effect has happened), and then, for the
// first request only:
//   drop: closes the client's connection without a reply (a lost reply, check C4), or
//   hold: keeps the reply for holdMs before passing it on (a slow reply, check C5).
// Later requests pass straight through. The reply it saw is kept, so a check can compare the
// retry's answer with what the first request would have been told.
// HTTP port of the stdio fault proxy in the exactly-once proof of concept. It never logs
// headers or bodies.
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Reply } from "./request.js";

export type Fault = { kind: "drop" } | { kind: "hold"; ms: number };

const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "content-length", "upgrade", "proxy-connection", "te", "trailer"]);

export class FaultProxy {
  private server?: Server;
  private armed = true;
  private readonly timers = new Set<NodeJS.Timeout>();
  private resolveSeen!: (r: Reply) => void;
  private rejectSeen!: (e: Error) => void;
  /** The upstream reply to the faulted request, once it has arrived. */
  readonly seen: Promise<Reply>;
  url = "";

  constructor(private readonly upstream: string, private readonly fault: Fault) {
    this.seen = new Promise<Reply>((res, rej) => {
      this.resolveSeen = res;
      this.rejectSeen = rej;
    });
    this.seen.catch(() => {}); // a check may never await it
  }

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      const faulted = this.armed;
      this.armed = false;
      void this.forward(req).then(
        (up) => {
          if (faulted) this.resolveSeen(up.reply);
          const pass = () => {
            if (res.destroyed) return;
            res.writeHead(up.reply.status, up.headers);
            res.end(up.raw);
          };
          if (!faulted) return pass();
          if (this.fault.kind === "drop") return req.socket.destroy();
          const t = setTimeout(() => {
            this.timers.delete(t);
            pass();
          }, this.fault.ms);
          this.timers.add(t);
        },
        (e: Error) => {
          if (faulted) this.rejectSeen(e);
          if (!res.headersSent) res.writeHead(502).end();
        },
      );
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    const addr = this.server.address();
    if (!addr || typeof addr === "string") throw new Error("no address");
    this.url = `http://127.0.0.1:${addr.port}`;
    return this.url;
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    const s = this.server;
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }

  private forward(req: IncomingMessage): Promise<{ reply: Reply; headers: Record<string, string>; raw: Buffer }> {
    const started = performance.now();
    const target = new URL(req.url ?? "/", this.upstream);
    // Keep any base path of the upstream (http://host/api + /payments).
    const base = new URL(this.upstream);
    if (base.pathname !== "/") target.pathname = base.pathname.replace(/\/+$/, "") + (req.url ?? "/").split("?")[0];
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !HOP_BY_HOP.has(k) && k !== "host") headers[k] = v;
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const up = send(target, { method: req.method, headers: { ...headers, "content-length": String(body.length) } }, (res) => {
          const out: Buffer[] = [];
          res.on("data", (c: Buffer) => out.push(c));
          res.on("end", () => {
            const raw = Buffer.concat(out);
            const passHeaders: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) if (v !== undefined && !HOP_BY_HOP.has(k)) passHeaders[k] = Array.isArray(v) ? v.join(", ") : v;
            const text = raw.toString("utf8");
            let parsed: unknown = text;
            if ((passHeaders["content-type"] ?? "").includes("json") && text) {
              try { parsed = JSON.parse(text); } catch { parsed = text; }
            }
            resolve({ reply: { status: res.statusCode ?? 0, headers: passHeaders, body: parsed, ms: Math.round(performance.now() - started) }, headers: passHeaders, raw });
          });
          res.on("error", reject);
        });
        up.on("error", reject);
        up.end(body);
      });
      req.on("error", reject);
    });
  }
}

/** Start a proxy for one case, run fn, always stop it. */
export async function withProxy<T>(upstream: string, fault: Fault, fn: (p: FaultProxy) => Promise<T>): Promise<T> {
  const p = new FaultProxy(upstream, fault);
  await p.start();
  try {
    return await fn(p);
  } finally {
    await p.stop();
  }
}
