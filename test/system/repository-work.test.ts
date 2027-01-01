// The checks of `test/behavioral/repository-work.mjs` on Drizzle, over PGlite: what a
// repository of the generated node app does with a row, its caller and its transaction.  That
// leg runs them nightly on a real Postgres, for both adapters; a change to the gate or to a
// store shows here first.

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { loadMigratableSource } from "../../src/api/evolve.js";
import { planTestRun } from "../../src/api/run-tests.js";
import { createFastHost, migrationStatements } from "../../src/cli/fast/host.js";
import { emissionFromLoom } from "../_helpers/generate.js";
import { entrySource, modelFor, pgliteStore } from "../behavioral/repository-work.mjs";

/** What the run is planned from; its text is replaced by the checks. */
const E2E = '\n  test e2e "checks" against d { expect(1).toBe(1) }\n}\n\nlanguage Domain {';

it("a repository keeps to its caller, its transaction and its row", async () => {
  const text = readFileSync(new URL("../behavioral/repository-work.ddd", import.meta.url), "utf8");
  const source = modelFor("drizzle", text).replace("\n}\n\nlanguage Domain {", E2E);
  const loaded = await loadMigratableSource(source);
  if ("error" in loaded) throw new Error(JSON.stringify(loaded.error));
  const emission = await emissionFromLoom(loaded.loom, { wholeHelpers: true });
  const files = new Map(emission.files);
  const { api } = planTestRun(loaded.loom, emission, {});
  const suite = api!.suites[0]!;
  files.set(
    "checks/checks.ts",
    entrySource("../d", "drizzle", pgliteStore(migrationStatements(files, api!))),
  );
  files.set(
    suite,
    `import { describe, expect, it } from "vitest";
import { run } from "${"../".repeat(suite.split("/").length - 1)}checks/checks";
describe("RepositoryWork e2e", () => { it("checks against d", async () => {
  const checks = await run();
  expect(checks.filter((c) => !c.ok)).toEqual([]);
  expect(checks.length).toBeGreaterThan(50);
}); });
`,
  );
  const host = createFastHost();
  try {
    const report = await host.run({ ...loaded, emission: { ...emission, files } });
    expect(report.error).toBeUndefined();
    expect(report.results.map((r) => r.error ?? r.status)).toEqual(["pass"]);
  } finally {
    await host.close();
  }
}, 120_000);
