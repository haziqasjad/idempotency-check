// Machine-readable report: the whole Report, with every observation.
import type { Report } from "../types.js";

export const REPORT_SCHEMA_VERSION = 1;

export function formatJson(report: Report): string {
  return JSON.stringify({ schemaVersion: REPORT_SCHEMA_VERSION, tool: "idempotency-check", ...report }, null, 2);
}
