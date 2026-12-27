// Config loading and checking, the JSON, JUnit and Markdown reports, and the CLI end to end.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findConfig, loadConfig, validateConfig, ConfigError } from "../src/core/config.js";
import { grade } from "../src/core/grade.js";
import { formatJson } from "../src/core/report/json.js";
import { formatJunit } from "../src/core/report/junit.js";
import { formatMarkdown } from "../src/core/report/markdown.js";
import { noDuplicates } from "../src/core/duplicates.js";
import { main } from "../src/cli.js";
import type { Observation, Report } from "../src/core/types.js";
import { withServer } from "./helpers.js";

const good = {
  baseUrl: "http://127.0.0.1:1",
  counter: { url: "http://127.0.0.1:1/count?ref={runId}" },
  operations: [{ id: "pay", method: "POST", path: "/p", body: { ref: "{runId}" } }],
};

describe("validateConfig", () => {
  test("a good config has no problems", () => assert.deepEqual(validateConfig(good), []));
  test("each problem is named in plain words", () => {
    const errs = validateConfig({
      baseUrl: "localhost",
      checks: ["C9"],
      operations: [
        { id: "a", method: "POST", body: { x: 1 }, key: { in: "query" }, parallel: -1 },
        { id: "a", method: "POST", path: "/b", body: { r: "{runId}" } },
      ],
    });
    for (const want of [
      /baseUrl must be an http/, /unknown check C9/, /give both method and path/, /no \{runId\} placeholder/,
      /key must be/, /parallel must be a non-negative/, /duplicate id "a"/, /no counter/,
    ]) assert.ok(errs.some((e) => want.test(e)), `missing ${want}: ${errs.join(" | ")}`);
  });
  test("{runId} may be in a header or the path instead of the body", () => {
    assert.deepEqual(validateConfig({ ...good, operations: [{ id: "p", method: "POST", path: "/orders/{runId}" }] }), []);
  });
});

describe("loading a config file", () => {
  test("JSON and .ts files load; a bad one throws ConfigError with every problem", async () => {
    const dir = await mkdtemp(join(tmpdir(), "idem-"));
    await writeFile(join(dir, "idempotency.config.json"), JSON.stringify(good));
    assert.equal(await findConfig(undefined, dir), join(dir, "idempotency.config.json"));
    assert.equal((await loadConfig(join(dir, "idempotency.config.json"))).baseUrl, good.baseUrl);
    await writeFile(join(dir, "c.ts"), `const n: number = 1;\nexport default { ...${JSON.stringify(good)}, settleMs: n };\n`);
    assert.equal((await loadConfig(join(dir, "c.ts"))).settleMs, 1);
    const noPath = { ...good, operations: [{ id: "createPayment", body: { r: "{runId}" } }] };
    await writeFile(join(dir, "nopath.json"), JSON.stringify(noPath));
    await assert.rejects(loadConfig(join(dir, "nopath.json")), /no method\/path and no spec/);
    assert.equal((await loadConfig(join(dir, "nopath.json"), { spec: "openapi.yaml" })).spec, "openapi.yaml", "--spec counts before checking");
    await writeFile(join(dir, "bad.json"), JSON.stringify({ operations: [] }));
    await assert.rejects(loadConfig(join(dir, "bad.json")), (e: unknown) => e instanceof ConfigError && /baseUrl/.test(e.message) && /operations/.test(e.message));
    await assert.rejects(findConfig(undefined, tmpdir() + "/does-not-exist"), ConfigError);
    await assert.rejects(findConfig("missing.json", dir), /config file not found/);
  });
});

const obs = (o: Partial<Observation>): Observation => ({
  check: "C1", operation: "createPayment", keyed: true, runId: "idem-1", requests: [{ label: "first", status: 201, ms: 5 }],
  intended: 1, failed: false, dup: noDuplicates(), notes: [], ...o,
});
const sample: Report = {
  startedAt: "2026-12-27T00:00:00.000Z", finishedAt: "2026-12-27T00:00:01.000Z", baseUrl: "http://api", strict: false,
  rows: grade([
    obs({ notes: ["one side effect"] }),
    obs({ check: "C2", risky: "replayed <first> & told \"ok\"" }),
    obs({ check: "C3", failed: true, notes: ["5 side effects | race"] }),
    obs({ check: "C7", notTestable: "C7 needs two users" }),
  ]),
};

describe("reports", () => {
  test("JSON has a schema version and every row", () => {
    const j = JSON.parse(formatJson(sample));
    assert.equal(j.schemaVersion, 1);
    assert.equal(j.rows.length, 4);
    assert.equal(j.rows[2].grade, "Unsafe");
  });
  test("JUnit: Unsafe is a failure, Not testable is skipped, the warning passes; text is escaped", () => {
    const x = formatJunit(sample);
    assert.match(x, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<testsuites name="idempotency-check" tests="4" failures="1" errors="0" skipped="1">/);
    assert.match(x, /<testsuite name="createPayment" tests="4" failures="1" errors="0" skipped="1"/);
    assert.match(x, /<testcase classname="createPayment" name="C3 Parallel requests with one key" time="0.005">\n      <failure message="5 side effects \| race" type="Unsafe">/);
    assert.match(x, /<skipped message="C7 needs two users"\/>/);
    assert.match(x, /<property name="warning" value="replayed &lt;first&gt; &amp; told &quot;ok&quot;"\/>/);
    assert.equal((x.match(/<testcase /g) ?? []).length, 4);
    assert.equal((x.match(/<\/testcase>/g) ?? []).length, 4);
    // Well-formed text: with the tags removed, no raw < or >, and & only in entities.
    const text = x.replace(/<\?xml[^>]*\?>/, "").replace(/<\/?[a-z-]+(\s+[a-z-]+="[^"<>]*")*\s*\/?>/g, "");
    assert.ok(!/[<>]/.test(text), "no raw < or > outside tags");
    assert.ok(!/&(?!(amp|lt|gt|quot|apos);)/.test(text), "no raw & outside entities");
  });
  test("Markdown: a table row per check, pipes escaped", () => {
    const m = formatMarkdown(sample);
    assert.match(m, /\| createPayment \| C3 Parallel requests with one key \| ❌ Unsafe \| 5 side effects \\\| race \|/);
    assert.match(m, /⚠️ Allowed by the draft but risky/);
    assert.match(m, /❌ 1 Unsafe · ⚠️ 1 Allowed by the draft but risky · ⏭️ 1 Not testable · ✅ 1 Safe/);
  });
});

describe("CLI", () => {
  test("check writes all three reports and exits 1 on an Unsafe grade", () =>
    withServer({ variant: "unsafe-no-scope" }, async (base) => {
      const dir = await mkdtemp(join(tmpdir(), "idem-"));
      const cfg = join(dir, "idempotency.config.json");
      await writeFile(cfg, JSON.stringify({
        baseUrl: base, settleMs: 10,
        users: { alice: { headers: { Authorization: "Bearer alice" } }, bob: { headers: { Authorization: "Bearer bob" } } },
        counter: { url: `${base}/admin/payments?reference={runId}` },
        operations: [{ id: "createPayment", method: "POST", path: "/payments", body: { amount: 5, currency: "usd", reference: "{runId}" } }],
      }));
      const log = console.log;
      console.log = () => {};
      let code: number;
      try {
        code = await main(["check", "-c", cfg, "--checks", "C1,C7", "--json", join(dir, "r/report.json"), "--junit", join(dir, "r/junit.xml"), "--markdown", join(dir, "r/summary.md")]);
      } finally {
        console.log = log;
      }
      assert.equal(code, 1);
      assert.equal(JSON.parse(await readFile(join(dir, "r/report.json"), "utf8")).rows.length, 2);
      assert.match(await readFile(join(dir, "r/junit.xml"), "utf8"), /failures="1"/);
      assert.match(await readFile(join(dir, "r/summary.md"), "utf8"), /security: bob was sent alice's reply/);
    }));
});

// Decision 011: a run that graded nothing fails with exit code 2, unless allowed.
describe("nothing graded", () => {
  async function runCli(args: string[], cfg: Record<string, unknown>) {
    const dir = await mkdtemp(join(tmpdir(), "idem-"));
    const file = join(dir, "idempotency.config.json");
    await writeFile(file, JSON.stringify(cfg));
    const log = console.log, err = console.error;
    const errors: string[] = [];
    console.log = () => {};
    console.error = (m: string) => errors.push(String(m));
    try {
      return { code: await main(["check", "-c", file, ...args]), errors };
    } finally {
      console.log = log;
      console.error = err;
    }
  }
  const cfg = (base: string, counter: string, extra: Record<string, unknown> = {}) => ({
    baseUrl: base, settleMs: 10,
    users: { alice: { headers: { Authorization: "Bearer alice" } } },
    counter: { url: `${base}${counter}` },
    operations: [{ id: "createPayment", method: "POST", path: "/payments", body: { amount: 5, currency: "usd", reference: "{runId}" } }],
    ...extra,
  });

  test("a broken counter (every case Not testable) exits 2 with a clear message", () =>
    withServer({ variant: "safe" }, async (base) => {
      const { code, errors } = await runCli(["--checks", "C1,C2"], cfg(base, "/no-such-counter?r={runId}"));
      assert.equal(code, 2);
      assert.match(errors.join("\n"), /nothing was graded/);
    }));

  test("--allow-untestable, or allowUntestable in the config, accepts such a run", () =>
    withServer({ variant: "safe" }, async (base) => {
      assert.equal((await runCli(["--checks", "C1", "--allow-untestable"], cfg(base, "/no-such-counter?r={runId}"))).code, 0);
      assert.equal((await runCli(["--checks", "C1"], cfg(base, "/no-such-counter?r={runId}", { allowUntestable: true }))).code, 0);
    }));

  test("a run where only some cases are Not testable still passes", () =>
    withServer({ variant: "safe" }, async (base) => {
      // C7 needs two users, so it is Not testable here; C1 is graded Safe.
      const { code } = await runCli(["--checks", "C1,C7"], cfg(base, "/admin/payments?reference={runId}"));
      assert.equal(code, 0);
    }));

  test("Unsafe still exits 1, before the nothing-graded rule", () =>
    withServer({ variant: "unsafe-new-key" }, async (base) => {
      assert.equal((await runCli(["--checks", "C1"], cfg(base, "/admin/payments?reference={runId}"))).code, 1);
    }));

  test("allowUntestable must be a boolean", () => {
    assert.ok(validateConfig({ ...good, allowUntestable: "yes" }).some((e) => /allowUntestable must be true or false/.test(e)));
  });
});
