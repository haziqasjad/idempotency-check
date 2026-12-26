// Check the reference webhook handler:
//   npm run webhook-handler -- --variant unsafe-no-dedupe --latency 200
//   npm run check -- check --config examples/webhooks.config.ts
import type { Config } from "../src/index.ts";

const base = process.env.BASE_URL ?? "http://127.0.0.1:4030";

// {eventId} gets a fresh event id per event; {runId} tags everything one case does.
const succeeded = { id: "{eventId}", type: "payment_intent.succeeded", data: { object: { id: "pi_{runId}", amount: 500, metadata: { reference: "{runId}" } } } };
const refunded = { id: "{eventId}", type: "charge.refunded", data: { object: { id: "ch_{runId}", payment_intent: "pi_{runId}", metadata: { reference: "{runId}" } } } };

const config: Config = {
  baseUrl: base,
  counter: { url: `${base}/admin/orders?reference={runId}`, path: "count" },
  webhooks: [
    {
      id: "stripeWebhook",
      url: "/webhooks",
      secret: "whsec_test_reference", // a test secret only
      // signer: "stripe" is the default; pass a function for any other provider's scheme.
      event: succeeded,
      outOfOrder: { events: [succeeded, refunded], state: { url: `${base}/admin/orders?reference={runId}`, path: "state" }, expected: "refunded" },
      deliveryTimeoutMs: 100,
    },
  ],
};
export default config;
