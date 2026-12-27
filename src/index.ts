// Public API.
export { runChecks, ALL_CHECKS, DEFAULT_CHECKS, type RunOptions } from "./core/run.js";
export { loadConfig, findConfig, validateConfig, ConfigError } from "./core/config.js";
export { formatJson } from "./core/report/json.js";
export { formatJunit } from "./core/report/junit.js";
export { formatMarkdown } from "./core/report/markdown.js";
export { FaultProxy, withProxy, type Fault } from "./core/proxy.js";
export { grade, nothingGraded, NOTHING_GRADED_MESSAGE } from "./core/grade.js";
export { formatConsole } from "./core/report/console.js";
export { loadSpec, listOperations, type SpecOperation } from "./core/spec.js";
export { readCount, CounterError } from "./core/counter.js";
export { compareReplies } from "./core/compare.js";
export { fetchTransport, type Transport, type OutRequest, type Reply } from "./core/request.js";
export { formatConsole as formatConsoleReport } from "./core/report/console.js";
export {
  DNAMES,
  DTYPES,
  duplicatesFromCount,
  duplicatesFromLedger,
  type RawCounts,
} from "./core/duplicates.js";
export * from "./core/types.js";
export { stripeSigner } from "./webhooks/signers.js";

import type { Config } from "./core/types.js";
/** Identity helper so a config file gets type checking: export default defineConfig({...}). */
export const defineConfig = (c: Config): Config => c;
