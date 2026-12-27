#!/usr/bin/env node
// idempotency-check check [--config file] [--spec openapi] [--checks C1,C2] [--operation id]...
//                         [--strict] [--json file] [--junit file] [--markdown file] [--verbose]
// idempotency-check list --spec openapi
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ConfigError, findConfig, loadConfig } from "./core/config.js";
import { NOTHING_GRADED_MESSAGE, nothingGraded } from "./core/grade.js";
import { formatConsole } from "./core/report/console.js";
import { formatJson } from "./core/report/json.js";
import { formatJunit } from "./core/report/junit.js";
import { formatMarkdown } from "./core/report/markdown.js";
import { ALL_CHECKS, runChecks } from "./core/run.js";
import { listOperations, loadSpec } from "./core/spec.js";
import { CHECK_NAMES, OPT_IN_CHECKS, type CheckId } from "./core/types.js";

const USAGE = `Usage:
  idempotency-check check [options]
  idempotency-check list --spec <openapi>
  idempotency-check checks

Options for check:
  -c, --config <file>    config file (default: idempotency.config.{ts,mjs,js,json})
  -s, --spec <file>      OpenAPI file, to look up method and path by operationId
  --checks C1,C2,...     checks to run (default: C1-C7; C8 key expiry runs only when named)
  --operation <id>       only this operation (repeatable)
  --strict               treat "Allowed by the draft but risky" as Unsafe
  --allow-untestable     do not fail when nothing could be graded
  --json <file>          also write a JSON report
  --junit <file>         also write a JUnit XML report
  --markdown <file>      also write a Markdown report (for example $GITHUB_STEP_SUMMARY)
  -v, --verbose          show every request of every case

Exit codes: 0 no Unsafe grade, 1 at least one Unsafe grade, 2 usage or setup error, or nothing
could be graded (every case Not testable; --allow-untestable turns this off).`;

class UsageError extends Error {}

async function write(file: string, text: string) {
  const abs = resolve(file);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, text);
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string", short: "c" },
      spec: { type: "string", short: "s" },
      checks: { type: "string" },
      operation: { type: "string", multiple: true },
      strict: { type: "boolean" },
      "allow-untestable": { type: "boolean" },
      json: { type: "string" },
      junit: { type: "string" },
      markdown: { type: "string" },
      verbose: { type: "boolean", short: "v", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const cmd = positionals[0];
  if (values.help || !cmd) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }

  if (cmd === "checks") {
    for (const c of ALL_CHECKS) console.log(`${c}  ${CHECK_NAMES[c]}${OPT_IN_CHECKS.includes(c) ? "  (opt-in)" : ""}`);
    return 0;
  }

  if (cmd === "list") {
    if (!values.spec) throw new UsageError("list needs --spec");
    for (const o of listOperations(await loadSpec(values.spec))) {
      const key = o.keyHeader ? ` [${o.keyHeader.name}${o.keyHeader.required ? ", required" : ""}]` : "";
      console.log(`${o.method.padEnd(6)} ${o.path}  ${o.operationId ?? "(no operationId)"}${key}`);
    }
    return 0;
  }

  if (cmd === "check") {
    const config = await loadConfig(await findConfig(values.config), values.spec ? { spec: values.spec } : {});
    const checks = values.checks?.split(",").map((s) => s.trim().toUpperCase()) as CheckId[] | undefined;
    if (checks) for (const c of checks) if (!ALL_CHECKS.includes(c)) throw new UsageError(`unknown check ${c}; available: ${ALL_CHECKS.join(", ")}`);
    const report = await runChecks(config, { checks, operations: values.operation, strict: values.strict });
    console.log(formatConsole(report, { color: process.stdout.isTTY, verbose: values.verbose }));
    if (values.json) await write(values.json, formatJson(report));
    if (values.junit) await write(values.junit, formatJunit(report));
    if (values.markdown) await write(values.markdown, formatMarkdown(report));
    if (report.rows.some((r) => r.grade === "Unsafe")) return 1;
    // A run that graded nothing is almost always a broken counter or setup: fail it (decision 011).
    if (nothingGraded(report.rows) && !(values["allow-untestable"] ?? config.allowUntestable)) {
      console.error(`error: ${NOTHING_GRADED_MESSAGE}. Use --allow-untestable to accept such a run.`);
      return 2;
    }
    return 0;
  }

  throw new UsageError(`unknown command "${cmd}"`);
}

// npm runs bins through a symlink, so compare real paths.
const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      if (e instanceof UsageError) console.error(`${e.message}\n\n${USAGE}`);
      else if (e instanceof ConfigError) console.error(e.message);
      else console.error(`error: ${(e as Error).message}`);
      process.exit(2);
    },
  );
}
