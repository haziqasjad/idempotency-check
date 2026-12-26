// Small JSON helpers: fill {runId} placeholders, read and write dot paths.

/** Deep-copy value, replacing {name} in every string with vars[name]. */
export function fill<T>(value: T, vars: Record<string, string>): T {
  if (typeof value === "string") {
    return value.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? vars[name]! : m)) as T;
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)])) as T;
  }
  return value;
}

const parts = (path: string) => path.split(".").filter(Boolean);

export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const p of parts(path)) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

/** Return a copy of obj with path set to value (objects are created along the way). */
export function setPath(obj: unknown, path: string, value: unknown): unknown {
  const ps = parts(path);
  if (ps.length === 0) return value;
  const root: Record<string, unknown> = obj && typeof obj === "object" ? structuredClone(obj as Record<string, unknown>) : {};
  let cur = root;
  for (const p of ps.slice(0, -1)) {
    const next = cur[p];
    cur[p] = next && typeof next === "object" ? next : {};
    cur = cur[p] as Record<string, unknown>;
  }
  cur[ps.at(-1)!] = value;
  return root;
}

export function deletePath(obj: unknown, path: string): unknown {
  if (!obj || typeof obj !== "object") return obj;
  const root = structuredClone(obj) as Record<string, unknown>;
  const ps = parts(path);
  let cur: unknown = root;
  for (const p of ps.slice(0, -1)) {
    if (!cur || typeof cur !== "object") return root;
    cur = (cur as Record<string, unknown>)[p];
  }
  if (cur && typeof cur === "object") delete (cur as Record<string, unknown>)[ps.at(-1)!];
  return root;
}
