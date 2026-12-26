// Run the checks against a locally started reference server:
//   npm run reference-server -- --variant keyed
//   npm run check -- check --config examples/reference.config.ts --spec reference-server/openapi.yaml
import type { Config } from "../src/index.ts";

const config: Config = {
  baseUrl: process.env.BASE_URL ?? "http://127.0.0.1:4020",
  users: { alice: { headers: { Authorization: "Bearer alice" } } },
  counter: { url: "http://127.0.0.1:4020/admin/payments?reference={runId}", path: "count" },
  operations: [
    {
      id: "createPayment", // method and path come from the spec
      body: { amount: 500, currency: "usd", reference: "{runId}" },
    },
  ],
};
export default config;
