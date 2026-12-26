// Run the checks against a locally started reference server:
//   npm run reference-server -- --variant keyed
//   npm run check -- check --config examples/reference.config.ts --spec reference-server/openapi.yaml
// Add --json, --junit or --markdown with a file name to write those reports too.
import type { Config } from "../src/index.ts";

const base = process.env.BASE_URL ?? "http://127.0.0.1:4020";

const config: Config = {
  baseUrl: base,
  // Two users, so C7 can check that keys are scoped per user.
  users: {
    alice: { headers: { Authorization: "Bearer alice" } },
    bob: { headers: { Authorization: "Bearer bob" } },
  },
  counter: { url: `${base}/admin/payments?reference={runId}`, path: "count" },
  operations: [
    {
      id: "createPayment", // method and path come from the spec
      body: { amount: 500, currency: "usd", reference: "{runId}" },
    },
  ],
};
export default config;
