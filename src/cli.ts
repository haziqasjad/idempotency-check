#!/usr/bin/env node
// idempotency-check check --config idem.config.ts [--checks C1,C2,...] [--operation id] [--verbose]
// idempotency-check list --spec openapi.yaml
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { formatConsole } from "./core/report/console.js";
import { ALL_CHECKS, runChecks } from "./core/run.js";
import { listOperations, loadSpec } from "./core/spec.js";
import type { CheckId, Config } from "./core/types.js";

const USAGE = `Usage:
  idempotency-check check --config <file> [--spec <openapi>] [--checks C1,C2,...] [--operation <id>]... [--strict] [--verbose]
  idempotency-check list --spec <openapi>

--strict   treat "Allowed by the draft but risky" as Unsafe (a failure)

Exit codes: 0 no Unsafe grade, 1 at least one Unsafe grade, 2 usage or setup error.
Without --strict, "Allowed by the draft but risky" is a warning and does not fail the run.`;

async function loadConfig(file: string): Promise<Config> {
  const abs = resolve(file);
  if (abs.endsWith(".json")) return JSON.parse(await readFile(abs, "utf8")) as Config;
  // .ts config files load through Node 22's built-in type stripping.
  const mod = (await import(pathToFileURL(abs).href)) as { default?: Config };
  if (!mod.default) throw new Error(`${file} has no default export`);
  return mod.default;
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
      verbose: { type: "boolean", short: "v", default: false },
      strict: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const cmd = positionals[0];
  if (values.help || !cmd) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }

  if (cmd === "list") {
    if (!values.spec) throw new UsageError("list needs --spec");
    const ops = listOperations(await loadSpec(values.spec));
    for (const o of ops) {
      const key = o.keyHeader ? ` [${o.keyHeader.name}${o.keyHeader.required ? ", required" : ""}]` : "";
      console.log(`${o.method.padEnd(6)} ${o.path}  ${o.operationId ?? "(no operationId)"}${key}`);
    }
    return 0;
  }

  if (cmd === "check") {
    if (!values.config) throw new UsageError("check needs --config");
    const config = await loadConfig(values.config);
    if (values.spec) config.spec = values.spec;
    const checks = values.checks?.split(",").map((s) => s.trim().toUpperCase()) as CheckId[] | undefined;
    if (checks) for (const c of checks) if (!ALL_CHECKS.includes(c)) throw new UsageError(`unknown check ${c}; available: ${ALL_CHECKS.join(", ")}`);
    const report = await runChecks(config, { checks, operations: values.operation, strict: values.strict });
    console.log(formatConsole(report, { color: process.stdout.isTTY, verbose: values.verbose }));
    return report.rows.some((r) => r.grade === "Unsafe") ? 1 : 0;
  }

  throw new UsageError(`unknown command "${cmd}"`);
}

class UsageError extends Error {}

// npm runs bins through a symlink, so compare real paths.
const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e instanceof UsageError ? `${e.message}\n\n${USAGE}` : `error: ${(e as Error).message}`);
      process.exit(2);
    },
  );
}
