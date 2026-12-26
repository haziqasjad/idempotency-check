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

export async function send(req: OutRequest, timeoutMs = 10_000): Promise<Reply> {
  const started = performance.now();
  const headers: Record<string, string> = { accept: "application/json", ...req.headers };
  let payload: string | undefined;
  if (req.body !== undefined) {
    payload = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
  }
  const res = await fetch(req.url, { method: req.method, headers, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body: unknown = text;
  if ((res.headers.get("content-type") ?? "").includes("json") && text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, headers: Object.fromEntries(res.headers), body, ms: Math.round(performance.now() - started) };
}

export const ok = (r: Reply) => r.status >= 200 && r.status < 300;
export const clientError = (r: Reply) => r.status >= 400 && r.status < 500;
