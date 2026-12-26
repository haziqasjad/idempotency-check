// Load an OpenAPI 3.x file (JSON or YAML) and list the operations worth checking: POST, PUT
// and PATCH, plus any operation marked x-idempotent: true. Operations marked
// x-idempotent: false are left out.
import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";

export interface SpecOperation {
  operationId?: string;
  method: string;
  path: string;
  summary?: string;
  /** Whether the operation documents an Idempotency-Key header, and whether it is required. */
  keyHeader?: { name: string; required: boolean };
}

const WRITE_METHODS = ["post", "put", "patch"];
const ALL_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
type Obj = Record<string, any>;

export async function loadSpec(file: string): Promise<Obj> {
  const text = await readFile(file, "utf8");
  const doc: unknown = file.endsWith(".json") ? JSON.parse(text) : parseYaml(text);
  if (!doc || typeof doc !== "object" || !("openapi" in doc)) throw new Error(`${file} is not an OpenAPI 3 document`);
  return doc as Obj;
}

export function listOperations(spec: Obj): SpecOperation[] {
  const out: SpecOperation[] = [];
  for (const [path, item] of Object.entries<Obj>(spec.paths ?? {})) {
    const shared: Obj[] = item.parameters ?? [];
    for (const method of ALL_METHODS) {
      const op: Obj | undefined = item[method];
      if (!op) continue;
      const marked = op["x-idempotent"];
      if (marked === false) continue;
      if (marked !== true && !WRITE_METHODS.includes(method)) continue;
      const params = [...shared, ...(op.parameters ?? [])].map((p) => resolve(spec, p));
      const header = params.find((p) => p?.in === "header" && /idempotency-key/i.test(p.name ?? ""));
      out.push({
        operationId: op.operationId,
        method: method.toUpperCase(),
        path,
        summary: op.summary,
        ...(header ? { keyHeader: { name: header.name, required: !!header.required } } : {}),
      });
    }
  }
  return out;
}

function resolve(spec: Obj, p: Obj): Obj {
  const ref: unknown = p?.$ref;
  if (typeof ref !== "string" || !ref.startsWith("#/")) return p;
  return ref.slice(2).split("/").reduce<any>((cur, seg) => cur?.[seg.replace(/~1/g, "/").replace(/~0/g, "~")], spec) ?? p;
}

export function findOperation(spec: Obj, operationId: string): SpecOperation | undefined {
  return listOperations(spec).find((o) => o.operationId === operationId)
    // also allow read-only methods when named explicitly
    ?? allOperations(spec).find((o) => o.operationId === operationId);
}

function allOperations(spec: Obj): SpecOperation[] {
  const out: SpecOperation[] = [];
  for (const [path, item] of Object.entries<Obj>(spec.paths ?? {})) {
    for (const method of ALL_METHODS) {
      const op: Obj | undefined = item[method];
      if (op) out.push({ operationId: op.operationId, method: method.toUpperCase(), path, summary: op.summary });
    }
  }
  return out;
}
