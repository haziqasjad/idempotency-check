// Helpers for checking a local Spree 6 Store API (see docs/targets/spree.md).
// Each case signs up a fresh customer (random @example.test email, password made at run time
// and never stored or printed) and builds the cart as far as the operation needs.
// Counters: Spree's own read endpoints (the default), and a database count through psql in
// the local Docker stack (the cross-check), so the app never grades itself alone.
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { Counter, CountContext, SetupContext } from "../../src/index.ts";

const run = promisify(execFile);

export const SPREE_URL = (process.env.SPREE_URL ?? "http://127.0.0.1:3100").replace(/\/+$/, "");
export const STORE_API = `${SPREE_URL}/api/v3/store`;
/** The store's publishable key (pk_...). Local only; never commit it. */
export const PK = process.env.SPREE_PUBLISHABLE_KEY ?? "";
/** The folder of the local Spree Docker project, for the database cross-check. */
export const SPREE_DIR = process.env.SPREE_DIR ?? "";

const pkHeaders = () => {
  if (!PK) throw new Error("set SPREE_PUBLISHABLE_KEY to the local store's publishable key");
  return { "X-Spree-API-Key": PK };
};

/** A test address in the sample data's only country. */
const ADDRESS = { first_name: "Test", last_name: "Customer", address1: "1 Test Street", city: "New York", postal_code: "10001", phone: "5555550100", country_iso: "US", state_abbr: "NY" };

type Step = "customer" | "cart" | "item" | "address" | "payment";
const ORDER: Step[] = ["customer", "cart", "item", "address", "payment"];

let variantId: Promise<string> | undefined;
let checkMethodId: string | undefined;

async function ok(ctx: SetupContext, method: string, path: string, body: unknown, bearer?: string) {
  const r = await ctx.send({ method, path, body, headers: { ...pkHeaders(), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) } });
  if (r.status < 200 || r.status >= 300) throw new Error(`${method} ${path} answered ${r.status}`);
  return r.body as Record<string, any>;
}

/** A setup function that goes as far as `upTo`: sign up, then cart, item, address, payment. */
export function setupUpTo(upTo: Step) {
  const steps = ORDER.slice(0, ORDER.indexOf(upTo) + 1);
  return async (ctx: SetupContext): Promise<Record<string, string>> => {
    const email = `idem-${randomUUID().slice(0, 12)}@example.test`;
    const password = `${randomBytes(16).toString("hex")}Aa1!`;
    const reg = await ok(ctx, "POST", "/customers", { email, password, password_confirmation: password, first_name: "Test", last_name: "Customer" });
    const vars: Record<string, string> = { customerToken: String(reg.token), customerEmail: email };
    if (!steps.includes("cart")) return vars;
    const cart = await ok(ctx, "POST", "/carts", {}, vars.customerToken);
    Object.assign(vars, { cartId: String(cart.id), cartToken: String(cart.token) });
    vars.variantId = await (variantId ??= findVariant(ctx));
    if (!steps.includes("item")) return vars;
    await ok(ctx, "POST", `/carts/${vars.cartId}/items`, { variant_id: vars.variantId, quantity: 1 }, vars.customerToken);
    if (!steps.includes("address")) return vars;
    await ok(ctx, "PATCH", `/carts/${vars.cartId}`, { email, shipping_address: ADDRESS, billing_address: ADDRESS }, vars.customerToken);
    const withMethods = await ok(ctx, "GET", `/carts/${vars.cartId}?expand=payment_methods`, undefined, vars.customerToken);
    checkMethodId ??= (withMethods.payment_methods as { id: string; type: string }[] | undefined)?.find((m) => m.type === "check")?.id;
    if (!checkMethodId) throw new Error("the cart offers no Check payment method; make Check visible on the storefront (docs/targets/spree.md)");
    vars.paymentMethodId = checkMethodId;
    if (!steps.includes("payment")) return vars;
    await ok(ctx, "POST", `/carts/${vars.cartId}/payments`, { payment_method_id: checkMethodId }, vars.customerToken);
    return vars;
  };
}

async function findVariant(ctx: SetupContext): Promise<string> {
  if (process.env.SPREE_VARIANT_ID) return process.env.SPREE_VARIANT_ID;
  const r = await ok(ctx, "GET", "/products?limit=25&expand=variants", undefined);
  for (const p of r.data ?? []) for (const v of p.variants ?? []) if (v.purchasable !== false && v.in_stock !== false) return String(v.id);
  throw new Error("no purchasable variant found; load the sample data (docs/targets/spree.md)");
}

async function storeGet(path: string, bearer: string): Promise<Record<string, any>> {
  const res = await fetch(`${STORE_API}${path}`, { headers: { accept: "application/json", ...pkHeaders(), Authorization: `Bearer ${bearer}` } });
  if (!res.ok) throw new Error(`GET ${path} answered ${res.status}`);
  return (await res.json()) as Record<string, any>;
}

/** Counters through Spree's own read endpoints, as the case's customer. */
export const apiCount = {
  carts: { count: async ({ vars }: CountContext) => ((await storeGet("/carts", vars.customerToken!)).data ?? []).length } satisfies Counter,
  items: { count: async ({ vars }: CountContext) => Number((await storeGet(`/carts/${vars.cartId}`, vars.customerToken!)).total_quantity ?? 0) } satisfies Counter,
  payments: {
    count: async ({ vars }: CountContext) =>
      ((await storeGet(`/carts/${vars.cartId}`, vars.customerToken!)).payments ?? []).filter((p: { status: string }) => p.status !== "invalid").length,
  } satisfies Counter,
  orders: { count: async ({ vars }: CountContext) => Number((await storeGet("/customers/me/orders", vars.customerToken!)).meta?.count ?? 0) } satisfies Counter,
};

/** Only plain tokens and test emails ever reach SQL. */
function safe(value: string | undefined, kind: "email" | "token"): string {
  const re = kind === "email" ? /^idem-[a-f0-9-]+@example\.test$/ : /^[A-Za-z0-9_-]+$/;
  if (!value || !re.test(value)) throw new Error(`refusing to put an unexpected ${kind} into SQL`);
  return value;
}

async function psql(sql: string): Promise<number> {
  if (!SPREE_DIR) throw new Error("set SPREE_DIR to the local Spree project folder for the database cross-check");
  const { stdout } = await run("docker", ["compose", "--project-directory", SPREE_DIR, "exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "spree_production", "-tAc", sql], { timeout: 15_000 });
  const n = Number(stdout.trim());
  if (!Number.isFinite(n)) throw new Error(`psql returned ${JSON.stringify(stdout.trim())}`);
  return n;
}

/** Counters straight from Spree's database (Spree 6.1.1 table names). */
export const dbCount = {
  carts: { count: async ({ vars }: CountContext) => psql(`select count(*) from spree_carts c join spree_customers u on u.id = c.customer_id where u.email = '${safe(vars.customerEmail, "email")}' and c.completed_at is null`) } satisfies Counter,
  items: { count: async ({ vars }: CountContext) => psql(`select coalesce(sum(li.quantity), 0) from spree_line_items li join spree_carts c on c.id = li.cart_id where c.token = '${safe(vars.cartToken, "token")}'`) } satisfies Counter,
  payments: { count: async ({ vars }: CountContext) => psql(`select count(*) from spree_payments p join spree_carts c on c.id = p.cart_id where c.token = '${safe(vars.cartToken, "token")}' and p.status <> 'invalid'`) } satisfies Counter,
  orders: { count: async ({ vars }: CountContext) => psql(`select count(*) from spree_orders o join spree_carts c on c.id = o.cart_id where c.token = '${safe(vars.cartToken, "token")}'`) } satisfies Counter,
};

/** The database cross-check, or none when SPREE_DIR is not set. */
export const cross = (c: Counter): Counter | undefined => (SPREE_DIR ? c : undefined);
