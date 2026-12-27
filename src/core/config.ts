// Load and check the user's config file. A config is a .ts, .js, .mjs or .json file whose
// default export (or whole content, for JSON) is a Config. .ts files load through Node 22's
// built-in type stripping.
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { providedNames } from "./setup.js";
import { CHECK_NAMES, type Config, type SetupHook } from "./types.js";

export const DEFAULT_CONFIG_FILES = ["idempotency.config.ts", "idempotency.config.mjs", "idempotency.config.js", "idempotency.config.json"];

export class ConfigError extends Error {}

/** The config file to use: the one given, or the first default name that exists. */
export async function findConfig(given?: string, cwd = process.cwd()): Promise<string> {
  if (given) {
    const p = resolve(cwd, given);
    try {
      await access(p);
    } catch {
      throw new ConfigError(`config file not found: ${p}`);
    }
    return p;
  }
  for (const name of DEFAULT_CONFIG_FILES) {
    const p = resolve(cwd, name);
    try {
      await access(p);
      return p;
    } catch {
      // try the next name
    }
  }
  throw new ConfigError(`no config file given and none found (looked for ${DEFAULT_CONFIG_FILES.join(", ")})`);
}

/** Load, apply command-line overrides (such as --spec), then check. */
export async function loadConfig(file: string, overrides: Partial<Config> = {}): Promise<Config> {
  let raw: unknown;
  if (file.endsWith(".json")) {
    raw = JSON.parse(await readFile(file, "utf8"));
  } else {
    const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    if (mod.default === undefined) throw new ConfigError(`${file} has no default export`);
    raw = mod.default;
  }
  if (raw && typeof raw === "object") raw = { ...raw, ...overrides };
  const errors = validateConfig(raw);
  if (errors.length) throw new ConfigError(`${file} has problems:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  return raw as Config;
}

/** Plain-language problems with a config, or an empty list. */
export function validateConfig(raw: unknown): string[] {
  const errs: string[] = [];
  if (!raw || typeof raw !== "object") return ["the config must be an object"];
  const c = raw as Record<string, unknown>;
  if (typeof c.baseUrl !== "string" || !/^https?:\/\//.test(c.baseUrl)) errs.push("baseUrl must be an http(s) URL");
  const hasOps = Array.isArray(c.operations) && c.operations.length > 0;
  const hasWebhooks = Array.isArray(c.webhooks) && c.webhooks.length > 0;
  if (c.operations !== undefined && !Array.isArray(c.operations)) errs.push("operations must be a list");
  if (c.webhooks !== undefined && !Array.isArray(c.webhooks)) errs.push("webhooks must be a list");
  if (!hasOps && !hasWebhooks) errs.push("the config needs operations, webhooks or both (non-empty lists)");
  const counterProblem = (v: unknown, where: string) => {
    if (v === undefined) return;
    const k = v as Record<string, unknown>;
    if (!k || typeof k !== "object" || (typeof k.url !== "string" && typeof k.count !== "function")) {
      errs.push(`${where} must have a url (string) or a count function`);
    }
  };
  counterProblem(c.counter, "counter");
  counterProblem(c.crossCheck, "crossCheck");
  if (c.setup !== undefined) setupProblems(c.setup, "setup", errs);
  for (const flag of ["strict", "allowUntestable"]) {
    if (c[flag] !== undefined && typeof c[flag] !== "boolean") errs.push(`${flag} must be true or false`);
  }
  if (c.users !== undefined && (typeof c.users !== "object" || c.users === null)) errs.push("users must be an object of named users");
  if (c.checks !== undefined) {
    if (!Array.isArray(c.checks)) errs.push("checks must be a list such as [\"C1\", \"C2\"]");
    else for (const ch of c.checks) if (!(String(ch) in CHECK_NAMES)) errs.push(`unknown check ${String(ch)}`);
  }
  const ids = new Set<string>();
  (Array.isArray(c.operations) ? c.operations : []).forEach((op: unknown, i: number) => {
    const o = op as Record<string, unknown>;
    const where = `operations[${i}]`;
    if (!o || typeof o !== "object") return errs.push(`${where} must be an object`);
    if (typeof o.id !== "string" || !o.id) errs.push(`${where} needs an id`);
    else if (ids.has(o.id)) errs.push(`${where}: duplicate id "${o.id}"`);
    else ids.add(o.id);
    if ((o.method === undefined) !== (o.path === undefined)) errs.push(`${where}: give both method and path, or neither (to look them up in the spec)`);
    if (o.method === undefined && c.spec === undefined) errs.push(`${where}: no method/path and no spec to look them up in`);
    if (o.key !== undefined) {
      const k = o.key as Record<string, unknown>;
      const okKey = k && ((k.in === "header" && typeof k.name === "string") || (k.in === "body" && typeof k.path === "string"));
      if (!okKey) errs.push(`${where}.key must be { in: "header", name } or { in: "body", path }`);
    }
    const setup = (o.setup ?? c.setup) as SetupHook | undefined;
    if (o.setup !== undefined) setupProblems(o.setup, `${where}.setup`, errs);
    if (!setup && !JSON.stringify([o.body ?? null, o.headers ?? null, o.path ?? null]).includes("{runId}")) {
      errs.push(`${where} has no {runId} placeholder in its body, headers or path, and no setup hook, so side effects cannot be counted per case`);
    }
    // Every {name} must be one the tool fills: runId, or a value the setup hook returns.
    const provided = providedNames(setup);
    if (provided) {
      const known = new Set(["runId", ...provided]);
      const opCounter = (o.counter ?? c.counter) as Record<string, unknown> | undefined;
      const places: [string, unknown][] = [["path", o.path], ["headers", o.headers], ["body", o.body]];
      if (opCounter && typeof opCounter.url === "string") places.push(["counter", [opCounter.url, opCounter.headers ?? null]]);
      const opCross = (o.crossCheck ?? c.crossCheck) as Record<string, unknown> | undefined;
      if (opCross && typeof opCross.url === "string") places.push(["crossCheck", [opCross.url, opCross.headers ?? null]]);
      for (const [place, v] of places) {
        for (const name of placeholders(v)) {
          if (name === "operation" && (place === "counter" || place === "crossCheck")) continue;
          if (!known.has(name)) errs.push(`${where}.${place} uses {${name}}, but ${setup ? "the setup hook does not extract it" : "there is no setup hook to provide it"}`);
        }
      }
    }
    counterProblem(o.counter, `${where}.counter`);
    counterProblem(o.crossCheck, `${where}.crossCheck`);
    if (o.counter === undefined && c.counter === undefined) errs.push(`${where} has no counter and the config has no default counter`);
    for (const n of ["parallel", "holdMs", "overlapDelayMs", "keyTtlMs", "expiryMarginMs"]) {
      if (o[n] !== undefined && (typeof o[n] !== "number" || (o[n] as number) < 0)) errs.push(`${where}.${n} must be a non-negative number`);
    }
  });
  const whIds = new Set<string>();
  (Array.isArray(c.webhooks) ? c.webhooks : []).forEach((wh: unknown, i: number) => {
    const w = wh as Record<string, unknown>;
    const where = `webhooks[${i}]`;
    if (!w || typeof w !== "object") return errs.push(`${where} must be an object`);
    if (typeof w.id !== "string" || !w.id) errs.push(`${where} needs an id`);
    else if (whIds.has(w.id) || ids.has(w.id)) errs.push(`${where}: duplicate id "${w.id}"`);
    else whIds.add(w.id);
    if (typeof w.url !== "string" || !w.url) errs.push(`${where} needs a url`);
    if (typeof w.secret !== "string" || !w.secret) errs.push(`${where} needs the signing secret`);
    if (w.signer !== undefined && w.signer !== "stripe" && typeof w.signer !== "function") errs.push(`${where}.signer must be "stripe" or a function`);
    if (w.event === undefined) errs.push(`${where} needs an example event`);
    else if (!JSON.stringify(w.event).includes("{runId}")) errs.push(`${where}.event has no {runId} placeholder, so side effects cannot be counted per case`);
    counterProblem(w.counter, `${where}.counter`);
    if (w.counter === undefined && c.counter === undefined) errs.push(`${where} has no counter and the config has no default counter`);
    if (w.outOfOrder !== undefined) {
      const o = w.outOfOrder as Record<string, unknown>;
      if (!o || !Array.isArray(o.events) || o.events.length < 2) errs.push(`${where}.outOfOrder.events must list at least two events`);
      const st = o?.state as Record<string, unknown> | undefined;
      if (!st || (typeof st.url !== "string" && typeof st.read !== "function")) errs.push(`${where}.outOfOrder.state must have a url or a read function`);
      if (o && !("expected" in o)) errs.push(`${where}.outOfOrder needs the expected final state`);
    }
    for (const n of ["toleranceSec", "deliveryTimeoutMs"]) {
      if (w[n] !== undefined && (typeof w[n] !== "number" || (w[n] as number) < 0)) errs.push(`${where}.${n} must be a non-negative number`);
    }
  });
  return errs;
}

function setupProblems(v: unknown, where: string, errs: string[]) {
  if (typeof v === "function") return;
  const s = v as Record<string, unknown>;
  if (!s || typeof s !== "object") return void errs.push(`${where} must be a request ({ path, extract }) or a function`);
  if (typeof s.path !== "string" || !s.path) errs.push(`${where}.path is required`);
  if (s.method !== undefined && typeof s.method !== "string") errs.push(`${where}.method must be a string such as "POST"`);
  const ex = s.extract as Record<string, unknown> | undefined;
  if (!ex || typeof ex !== "object" || Object.keys(ex).length === 0) errs.push(`${where}.extract must name at least one value, for example { cartId: "id" }`);
  else for (const [k, p] of Object.entries(ex)) {
    if (!/^\w+$/.test(k)) errs.push(`${where}.extract: "${k}" is not a valid value name (letters, digits, _)`);
    if (k === "runId") errs.push(`${where}.extract: runId is set by the tool and cannot be extracted`);
    if (typeof p !== "string" || !p) errs.push(`${where}.extract.${k} must be a dot path into the reply, such as "data.id"`);
  }
}

/** {name} placeholders used anywhere in a JSON-like value. */
function placeholders(v: unknown): string[] {
  const out = new Set<string>();
  for (const m of JSON.stringify(v ?? null).matchAll(/\{(\w+)\}/g)) out.add(m[1]!);
  return [...out];
}
