// The per-case setup hook (decision 009). Some APIs nest the call under test inside a resource
// that each case must create first, such as a cart with its own token. The hook runs once per
// case and per user, before that user's first request in the case, and its values fill {name}
// placeholders. Setup requests go straight to the server, never through the fault proxy.
import { prepare, type OutRequest, type Transport } from "./request.js";
import { fill, getPath } from "./template.js";
import type { SetupContext, SetupHook } from "./types.js";

export class SetupError extends Error {}

export interface SetupArgs {
  hook: SetupHook;
  runId: string;
  operation: string;
  user?: string;
  userHeaders: Record<string, string>;
  baseUrl: string;
  transport: Transport;
  timeoutMs: number;
}

export const joinUrl = (base: string, path: string) => base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");

export async function runSetup(a: SetupArgs): Promise<Record<string, string>> {
  const send: SetupContext["send"] = async (req) => {
    const out: OutRequest = { method: req.method.toUpperCase(), url: joinUrl(a.baseUrl, req.path), headers: { ...a.userHeaders, ...req.headers }, body: req.body };
    prepare(out); // same serialisation as the checks' own requests
    const r = await a.transport(out, a.timeoutMs);
    return { status: r.status, headers: r.headers, body: r.body };
  };

  if (typeof a.hook === "function") {
    let vars: unknown;
    try {
      vars = await a.hook({ runId: a.runId, operation: a.operation, user: a.user, userHeaders: a.userHeaders, baseUrl: a.baseUrl, send });
    } catch (e) {
      throw new SetupError(`setup function threw: ${(e as Error).message}`);
    }
    if (!vars || typeof vars !== "object") throw new SetupError("setup function must return an object of values");
    return Object.fromEntries(Object.entries(vars as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
  }

  const method = (a.hook.method ?? "POST").toUpperCase();
  const path = fill(a.hook.path, { runId: a.runId });
  const r = await send({ method, path, headers: fill(a.hook.headers, { runId: a.runId }), body: fill(a.hook.body, { runId: a.runId }) }).catch((e: Error) => {
    throw new SetupError(`${method} ${path} got no reply: ${e.message}`);
  });
  if (r.status < 200 || r.status >= 300) throw new SetupError(`${method} ${path} answered ${r.status}`);
  const vars: Record<string, string> = {};
  for (const [name, at] of Object.entries(a.hook.extract)) {
    const v = getPath(r.body, at);
    if (typeof v !== "string" && typeof v !== "number") throw new SetupError(`the reply to ${method} ${path} has no "${at}" for {${name}}`);
    vars[name] = String(v);
  }
  return vars;
}

/** Names a setup hook provides, when that can be known before running it (declarative form). */
export function providedNames(hook: SetupHook | undefined): string[] | undefined {
  if (!hook) return [];
  if (typeof hook === "function") return undefined;
  return Object.keys(hook.extract ?? {});
}
