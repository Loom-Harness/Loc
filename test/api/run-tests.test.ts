import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { loadMigratableSource } from "../../src/api/evolve.js";
import {
  buildRunReport,
  planTestRun,
  type RunTestsReport,
  runTests,
  type TestRunner,
  type TestRunResult,
} from "../../src/api/run-tests.js";
import { migrationStatements } from "../../src/cli/fast/host.js";
import { dependencySet, fastCacheDir } from "../../src/cli/fast/modules.js";
import { integrationShim, isIntegrationSuite } from "../../src/cli/fast/suite-shims.js";
import { createServer } from "../../src/mcp/server.js";
import { runTestsTool, TOOLS } from "../../src/tools/index.js";
import { PLATFORM_ROLE_SQL } from "../../src/util/platform-role-sql.js";
import { generateSystemResult } from "../_helpers/generate.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

// ---------------------------------------------------------------------------
// The pure half of the fast test run (src/api/run-tests.ts) and its wiring into
// the tool, the MCP server and `ddd verify`.  Executing a plan needs installed
// packages, so that half — and its agreement with the normally generated run —
// is the behavioural node leg's (test/behavioral/fast-run.mjs).
// ---------------------------------------------------------------------------

const REPO = path.resolve(import.meta.dirname, "..", "..");
const FAST_RUN = fs.readFileSync(path.join(REPO, "test/behavioral/fast-run.ddd"), "utf8");

async function planned(source: string, input = {}) {
  const loaded = await loadMigratableSource(source);
  if ("error" in loaded) throw new Error(loaded.error.map((d) => d.message).join("\n"));
  const emission = await generateSystemResult(source);
  return { loom: loaded.loom, emission, plan: planTestRun(loaded.loom, emission, input) };
}

const pass = (suite: string, name: string, kind: "unit" | "api" = "unit"): TestRunResult => ({
  suite,
  name,
  kind,
  status: "pass",
});

/** A runner that says every declared unit test passed. */
const passing: TestRunner = {
  async run({ loom }) {
    const ran = loom.traceability.execTests
      .filter((t) => t.kind === "unit")
      .map((t) => pass(t.suite, t.name));
    return buildRunReport(loom, undefined, ran, { durationMs: 1 });
  },
};

describe("planTestRun", () => {
  it("runs the unit suites and the one node app", async () => {
    const { plan } = await planned(FAST_RUN);
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]?.root).toBe("d");
    expect(plan.api).toMatchObject({ root: "d", slug: "d", baseEnv: "E2E_D_BASE" });
    expect(plan.apiSkipped).toBeUndefined();
    expect(migrationStatements(plan.files, plan.api!).join("\n")).toMatch(/CREATE TABLE/i);
  });

  it.each([
    ["resources", /outside the process: .*\(s3\)/],
    ["several-databases", /several databases/],
  ])("%s boots no app, and says why", async (id, reason) => {
    const { plan } = await planned(corpusSourceFor(id, "node"));
    expect(plan.api).toBeUndefined();
    expect(plan.apiSkipped).toMatch(reason);
  });

  it("makes the platform role of an app with row-level security, and of no other", async () => {
    const source = corpusSourceFor("timer-each-tenant", "node");
    const secured = source.replace("for: Work, kind: state, use: primary", "$&, rowSecurity: on");
    const last = async (src: string) => {
      const { plan } = await planned(src);
      return migrationStatements(plan.files, plan.api!).at(-1);
    };
    expect(await last(secured)).toBe(PLATFORM_ROLE_SQL);
    expect(await last(source)).not.toBe(PLATFORM_ROLE_SQL);
  });

  it("boots no app that stores through MikroORM, and still runs its unit suites", async () => {
    const source = FAST_RUN.replace("platform: node", "platform: node { persistence: mikroorm }");
    expect(source).not.toBe(FAST_RUN);
    const { plan } = await planned(source);
    expect(plan.api).toBeUndefined();
    expect(plan.apiSkipped).toMatch(/MikroORM/);
    expect(plan.units).toHaveLength(1);
  });

  it("boots no app of a model with two node deployables", async () => {
    const source = FAST_RUN.replace(
      "  api OrderingApi",
      "  subdomain Trail { context Notes { } }\n  api OrderingApi",
    ).replace(
      "  test e2e",
      "  deployable e { platform: node contexts: [Notes] serves: none port: 3001 }\n\n  test e2e",
    );
    const { plan } = await planned(source);
    expect(plan.api).toBeUndefined();
    expect(plan.apiSkipped).toMatch(/2 node deployables \(d, e\)/);
    expect(plan.units.map((u) => u.root)).toEqual(["d"]);
    // A context's suite gets a database of its own, so a second app does not stop it.
    expect(plan.integration.map((u) => u.root)).toEqual(["d"]);
  });

  it("plans a context's suite apart from the unit suites, and says why one cannot run", async () => {
    const { plan } = await planned(FAST_RUN);
    expect(plan.integration).toEqual([
      { root: "d", suites: ["d/test/ordering.integration.test.ts"] },
    ]);
    expect(plan.units[0]!.suites).not.toContain("d/test/ordering.integration.test.ts");
    const mikro = await planned(
      FAST_RUN.replace("platform: node", "platform: node { persistence: mikroorm }"),
    );
    expect(mikro.plan.integration).toEqual([]);
    const { results } = buildRunReport(mikro.loom, mikro.plan, [], { durationMs: 1 });
    const stored = results.find((r) => r.name === "an order is stored");
    expect(stored).toMatchObject({ status: "skip", reason: expect.stringMatching(/MikroORM/) });
  });

  it("gives an integration suite the run's database, and no other module", () => {
    expect(isIntegrationSuite("d/test/c.integration.test.ts")).toBe(true);
    expect(isIntegrationSuite("d/c/note.test.ts")).toBe(false);
    for (const given of ["pg", "drizzle-orm/node-postgres", "../platform/migrate"]) {
      expect(integrationShim(given), given).toBeDefined();
    }
    for (const kept of ["drizzle-orm", "vitest", "./work", "../platform/work"]) {
      expect(integrationShim(kept), kept).toBeUndefined();
    }
  });

  it("names the extern implementations it was not given, and takes the ones it was", async () => {
    const source = corpusSourceFor("extern", "node");
    const { plan, emission } = await planned(source);
    const paths = [...emission.hatches.keys()].sort();
    expect(paths.length).toBeGreaterThan(0);
    expect(plan.missing).toEqual(paths);
    const implementations = paths.map((p) => ({ path: p, content: "// mine" }));
    const given = (await planned(source, { implementations })).plan;
    expect(given.missing).toEqual([]);
    expect(given.files.get(paths[0]!)).toBe("// mine");
  });
});

describe("buildRunReport", () => {
  it("reports every declared test, and never one that did not run as passed", async () => {
    const { loom, plan } = await planned(FAST_RUN);
    const report = buildRunReport(loom, plan, [pass("Order", "a negative total is refused")], {
      durationMs: 1,
      error: "boot failed\n  at x",
    });
    expect(report.summary).toEqual({ passed: 1, failed: 0, skipped: 5 });
    expect(report.ok).toBe(false);
    for (const r of report.results.slice(1)) {
      expect(r.status).toBe("skip");
      expect(r.reason).toBe("the run stopped before this test: boot failed");
    }
    expect(report.verification?.requirements["AC-2"]?.verdict).toBe("UNVERIFIED");
  });

  it("is not ok when tests are declared and none ran", async () => {
    const { loom, plan } = await planned(FAST_RUN);
    expect(buildRunReport(loom, plan, [], { durationMs: 1 }).ok).toBe(false);
  });

  it("knows an api result by its title, which names the backend", async () => {
    const { loom, plan } = await planned(FAST_RUN);
    const ran = [pass("FastRun e2e", "an order reads back against d", "api")];
    const { results } = buildRunReport(loom, plan, ran, { durationMs: 1 });
    expect(results.map((r) => r.name)).not.toContain("an order reads back");
  });
});

describe("the fast run's packages", () => {
  it("are the generated project's own versions, with vitest's expect at its vitest", async () => {
    const { emission } = await planned(FAST_RUN);
    const own = JSON.parse(emission.files.get("d/package.json")!);
    const set = dependencySet(emission.files, ["d"]);
    expect(set).toMatchObject(own.dependencies);
    expect(set["@vitest/expect"]).toBe(own.devDependencies.vitest);
  });

  it("use the behavioural tier's PGlite and esbuild", () => {
    const lock = JSON.parse(
      fs.readFileSync(path.join(REPO, "test/behavioral/package-lock.json"), "utf8"),
    );
    const set = dependencySet(new Map(), []);
    expect(Object.keys(set).sort()).toEqual(["@electric-sql/pglite", "esbuild"]);
    for (const [name, version] of Object.entries(set)) {
      expect(lock.packages[`node_modules/${name}`].version, name).toBe(version);
    }
  });

  it("are kept outside the project", () => {
    expect(fastCacheDir({ XDG_CACHE_HOME: "/x" })).toBe("/x/loom/fast-tests");
    expect(fastCacheDir({ LOOM_CACHE_DIR: "/y" })).toBe("/y/fast-tests");
  });
});

describe("loom_run_tests", () => {
  it("runs nothing on a model that does not validate, and returns its diagnostics", async () => {
    const runner: TestRunner = { run: () => Promise.reject(new Error("ran")) };
    const report = await runTests("context C { aggregate A { b: B } aggregate B {} }", runner);
    expect(report.ok).toBe(false);
    expect(report.diagnostics.map((d) => d.code)).toContain("loom.bare-aggregate-in-type");
  });

  it("is a host tool: the MCP server offers and dispatches it when given a runner", async () => {
    expect(TOOLS.map((t) => t.name)).not.toContain("loom_run_tests");
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer([runTestsTool(passing)]).connect(b);
    const client = new Client({ name: "test-host", version: "0.0.0" }, { capabilities: {} });
    await client.connect(a);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(TOOLS.length + 1);
    expect(tools.map((t) => t.name)).toContain("loom_run_tests");
    const answer = await client.callTool({
      name: "loom_run_tests",
      arguments: { source: FAST_RUN },
    });
    const report = JSON.parse((answer.content as { text: string }[])[0]!.text) as RunTestsReport;
    expect(report.summary).toEqual({ passed: 4, failed: 0, skipped: 2 });
  });

  it.each([
    [{}, /'source'/],
    [{ source: "", claims: [] }, /'claims'/],
    [{ source: "", implementations: [{ path: "a" }] }, /'implementations'/],
  ])("refuses %j", (args, message) => {
    expect(() => runTestsTool(passing).handler(args)).toThrow(message);
  });
});

describe("the report as a `ddd verify --results` document", () => {
  it("is read unchanged, and gives the verdicts the report carries", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-run-tests-"));
    try {
      const report = await runTests(FAST_RUN, passing);
      const model = path.join(dir, "main.ddd");
      const results = path.join(dir, "results.json");
      fs.writeFileSync(model, FAST_RUN);
      fs.writeFileSync(results, JSON.stringify(report));
      const r = spawnSync(
        "node",
        [path.join(REPO, "bin/cli.js"), "verify", model, "--results", results, "--json"],
        { encoding: "utf8" },
      );
      expect(r.stderr).not.toMatch(/Could not parse/);
      expect(JSON.parse(r.stdout).requirements).toEqual(report.verification?.requirements);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
