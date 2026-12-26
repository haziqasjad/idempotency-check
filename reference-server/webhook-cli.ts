// Run the reference webhook handler on its own, for trying the webhook checks by hand.
//   npm run webhook-handler -- --variant unsafe-late-dedupe --port 4030 --latency 200
import { parseArgs } from "node:util";
import { WebhookHandler, WEBHOOK_VARIANTS, WEBHOOK_PLANTED, type WebhookVariant } from "./webhook-handler.js";

const { values } = parseArgs({
  options: {
    variant: { type: "string", default: "safe" },
    port: { type: "string", default: "4030" },
    latency: { type: "string", default: "0" },
  },
});
const variant = values.variant as WebhookVariant;
if (!WEBHOOK_VARIANTS.includes(variant)) {
  console.error(`Unknown variant "${variant}". Choose one of: ${WEBHOOK_VARIANTS.join(", ")}`);
  process.exit(2);
}
const handler = new WebhookHandler({ variant, latencyMs: Number(values.latency) });
const url = await handler.start(Number(values.port));
console.log(`reference webhook handler (${variant}) listening on ${url}/webhooks, secret ${handler.secret}`);
console.log(`planted bug: ${WEBHOOK_PLANTED[variant].bug}`);
