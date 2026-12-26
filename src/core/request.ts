// Send one HTTP request with the built-in fetch and capture the reply.

export interface OutRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

export interface Reply {
  status: number;
  headers: Record<string, string>;
  /** Parsed JSON when the reply is JSON, otherwise the text. */
  body: unknown;
  ms: number;
}

/** How requests are sent. The default uses fetch; the Playwright fixture uses its APIRequestContext. */
export type Transport = (req: OutRequest, timeoutMs: number) => Promise<Reply>;

/** Headers and payload as sent: JSON bodies are serialised, with a JSON content type unless one is set. */
export function prepare(req: OutRequest): { headers: Record<string, string>; payload?: string } {
  const headers: Record<string, string> = { accept: "application/json", ...req.headers };
  if (req.body === undefined) return { headers };
  const payload = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
  return { headers, payload };
}

/** Parse a reply body as JSON when its content type says so, otherwise keep the text. */
export function parseBody(contentType: string | undefined, text: string): unknown {
  if (!(contentType ?? "").includes("json") || !text) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const fetchTransport: Transport = async (req, timeoutMs) => {
  const started = performance.now();
  const { headers, payload } = prepare(req);
  const res = await fetch(req.url, { method: req.method, headers, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  return { status: res.status, headers: Object.fromEntries(res.headers), body: parseBody(res.headers.get("content-type") ?? undefined, text), ms: Math.round(performance.now() - started) };
};

export function send(req: OutRequest, timeoutMs = 10_000): Promise<Reply> {
  return fetchTransport(req, timeoutMs);
}

export const ok = (r: Reply) => r.status >= 200 && r.status < 300;
export const clientError = (r: Reply) => r.status >= 400 && r.status < 500;
