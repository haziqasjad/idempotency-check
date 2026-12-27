// idempotency-check against a local Spree 6.1.1 Store API, as a signed-in customer.
// Set up Spree first (docs/targets/spree.md), then:
//   SPREE_PUBLISHABLE_KEY=pk_... SPREE_DIR=/path/to/spree-project \
//     npm run check -- check --config examples/spree/idempotency.config.ts
// Local only, offline Check payments, never a live shop.
import type { Config } from "../../src/index.ts";
import { apiCount, cross, dbCount, PK, STORE_API, setupUpTo } from "./spree.ts";

// Without SPREE_PUBLISHABLE_KEY every case is Not testable: setup says what is missing.
const signedIn = { "X-Spree-API-Key": PK, Authorization: "Bearer {customerToken}" };

const config: Config = {
  baseUrl: STORE_API,
  settleMs: 300,
  // Two users, so C7 runs: each signs up as their own customer in the setup step.
  users: { customerA: {}, customerB: {} },
  operations: [
    {
      id: "createCart",
      method: "POST",
      path: "/carts",
      headers: signedIn,
      body: {},
      effect: "record",
      setup: setupUpTo("customer"),
      counter: apiCount.carts,
      crossCheck: cross(dbCount.carts),
    },
    {
      id: "addItem",
      method: "POST",
      path: "/carts/{cartId}/items",
      headers: signedIn,
      body: { variant_id: "{variantId}", quantity: 1 },
      effect: "record",
      setup: setupUpTo("cart"),
      counter: apiCount.items,
      crossCheck: cross(dbCount.items),
    },
    {
      id: "addPayment",
      method: "POST",
      path: "/carts/{cartId}/payments",
      headers: signedIn,
      body: { payment_method_id: "{paymentMethodId}" },
      effect: "charge",
      setup: setupUpTo("address"),
      counter: apiCount.payments,
      crossCheck: cross(dbCount.payments),
    },
    {
      id: "completeCart",
      method: "POST",
      path: "/carts/{cartId}/complete",
      headers: signedIn,
      body: {},
      effect: "charge",
      setup: setupUpTo("payment"),
      counter: apiCount.orders,
      crossCheck: cross(dbCount.orders),
    },
  ],
};
export default config;
