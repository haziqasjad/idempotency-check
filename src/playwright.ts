// Playwright fixture. Requests go through Playwright's APIRequestContext, so they show up in
// traces and use the project's request settings.
//
//   import { test } from "idempotency-check/playwright";
//   test.use({ idempotencyConfig: "idempotency.config.ts" });
//   test("payments are retry-safe", async ({ idem }) => {
//     await idem.check("createPayment", { checks: ["C1", "C3"] });
//   });
//
// check() fails the test when any grade is Unsafe; run() only returns the report. Both attach
// the Markdown and JSON reports to the test.
import { test as base, expect, type APIRequestContext } from "@playwright/test";
import { ConfigError, findConfig, loadConfig, validateConfig } from "./core/config.js";
import { NOTHING_GRADED_MESSAGE, nothingGraded } from "./core/grade.js";
import { formatConsole } from "./core/report/console.js";
import { formatJson } from "./core/report/json.js";
import { formatMarkdown } from "./core/report/markdown.js";
import { parseBody, prepare, type Transport } from "./core/request.js";
import { runChecks } from "./core/run.js";
import type { CheckId, Config, OperationConfig, Report } from "./core/types.js";

export interface IdemCheckOptions {
  checks?: CheckId[];
  strict?: boolean;
  /** Do not fail when nothing could be graded (decision 011). */
  allowUntestable?: boolean;
  /** Changes to the config for this call only, for example a different baseUrl or users. */
  config?: Partial<Config>;
}

export interface Idem {
  /** Run checks on one operation (an id from the config, or a full operation) and return the report. */
  run(operation: string | OperationConfig, opts?: IdemCheckOptions): Promise<Report>;
  /** Like run(), but fails the test when any grade is Unsafe, or when nothing could be graded. */
  check(operation: string | OperationConfig, opts?: IdemCheckOptions): Promise<Report>;
}

export interface IdemFixtures {
  /** A Config object, or the path of a config file. Default: idempotency.config.* in the working directory. */
  idempotencyConfig: Config | string | undefined;
  idem: Idem;
}

export function playwrightTransport(request: APIRequestContext): Transport {
  return async (req, timeoutMs) => {
    const started = performance.now();
    const { headers, payload } = prepare(req);
    const res = await request.fetch(req.url, { method: req.method, headers, data: payload, timeout: timeoutMs, failOnStatusCode: false, maxRedirects: 0 });
    const resHeaders = res.headers();
    return { status: res.status(), headers: resHeaders, body: parseBody(resHeaders["content-type"], await res.text()), ms: Math.round(performance.now() - started) };
  };
}

export const test = base.extend<IdemFixtures>({
  idempotencyConfig: [undefined, { option: true }],
  idem: async ({ idempotencyConfig, request }, use, testInfo) => {
    let loaded: Partial<Config> | undefined;
    // With no idempotencyConfig and no config file, each call must pass a complete config.
    const baseConfig = async (): Promise<Partial<Config>> => {
      if (loaded) return loaded;
      if (typeof idempotencyConfig === "object") return (loaded = idempotencyConfig);
      try {
        return (loaded = await loadConfig(await findConfig(idempotencyConfig)));
      } catch (e) {
        if (idempotencyConfig === undefined && e instanceof ConfigError && /none found/.test(e.message)) return (loaded = {});
        throw e;
      }
    };
    const transport = playwrightTransport(request);

    const run: Idem["run"] = async (operation, opts = {}) => {
      const config = { ...(await baseConfig()), ...opts.config } as Config;
      const op = typeof operation === "string" ? operation : operation.id;
      if (typeof operation !== "string") config.operations = [...(config.operations ?? []).filter((o) => o.id !== op), operation];
      const problems = validateConfig(config);
      if (problems.length) throw new ConfigError(`idempotency-check config has problems:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
      const report = await runChecks(config, { checks: opts.checks, strict: opts.strict, operations: [op], transport });
      await testInfo.attach(`idempotency-check ${op}.md`, { body: formatMarkdown(report), contentType: "text/markdown" });
      await testInfo.attach(`idempotency-check ${op}.json`, { body: formatJson(report), contentType: "application/json" });
      return report;
    };

    await use({
      run,
      async check(operation, opts) {
        const report = await run(operation, opts);
        const unsafe = report.rows.filter((r) => r.grade === "Unsafe");
        if (unsafe.length) throw new Error(`idempotency-check: ${unsafe.length} Unsafe\n\n${formatConsole(report)}`);
        const allow = opts?.allowUntestable ?? opts?.config?.allowUntestable ?? (await baseConfig()).allowUntestable;
        if (nothingGraded(report.rows) && !allow) throw new Error(`idempotency-check: ${NOTHING_GRADED_MESSAGE}\n\n${formatConsole(report)}`);
        return report;
      },
    });
  },
});

export { expect };
