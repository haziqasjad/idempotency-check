// Run the reference server on its own, for trying the checker by hand.
//   npm run reference-server -- --variant unsafe-no-lock --port 4020 --latency 200
import { parseArgs } from "node:util";
import { ReferenceServer, VARIANTS, PLANTED, type Variant } from "./server.js";

const { values } = parseArgs({
  options: {
    variant: { type: "string", default: "safe" },
    port: { type: "string", default: "4020" },
    latency: { type: "string", default: "0" },
    "key-in": { type: "string", default: "header" },
    "ttl-ms": { type: "string" },
    carts: { type: "boolean", default: false },
  },
});

const variant = values.variant as Variant;
if (!VARIANTS.includes(variant)) {
  console.error(`Unknown variant "${variant}". Choose one of: ${VARIANTS.join(", ")}`);
  process.exit(2);
}
const server = new ReferenceServer({
  variant,
  latencyMs: Number(values.latency),
  keyIn: values["key-in"] === "body" ? "body" : "header",
  ...(values["ttl-ms"] ? { ttlMs: Number(values["ttl-ms"]) } : {}),
  carts: values.carts,
});
const url = await server.start(Number(values.port));
console.log(`reference server (${variant}${values.carts ? ", cart mode" : ""}) listening on ${url}`);
console.log(`planted bug: ${PLANTED[variant].bug}`);
