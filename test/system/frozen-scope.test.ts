// The frozen-target CI legs run per-PR only when the frozen-output lock is
// re-minted (or `run-frozen` is set), nightly, and never in the merge queue —
// docs/ci-gating.md → "Frozen-target legs".  This pins the decision
// (`scripts/frozen-scope.mjs`) and that every frozen workflow is wired to it.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs script, no declarations
import { selectCells } from "../../scripts/ci-cells.mjs";
// @ts-expect-error — plain .mjs script, no declarations
import { decide, FROZEN_LABEL, touchesFrozenLock } from "../../scripts/frozen-scope.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const workflowsDir = path.join(repo, ".github/workflows");
const read = (f: string): string => readFileSync(path.join(workflowsDir, f), "utf8");

/** What `LOOM_FROZEN_OUTPUT_UPDATE=1` rewrites (test/_helpers/frozen-output-lock.ts). */
const REMINT_PATHS = [
  "test/system/frozen-output/shard-0.lock.json",
  "test/system/frozen-output/shard-3.lock.json",
  "test/fixtures/frozen-output/0001e9f9860e7cbe.ddd.txt",
  "test/_helpers/frozen-output-lock.ts",
];
/** A node-only / shared change: must not wake a frozen leg. */
const NODE_ONLY_PATHS = [
  "src/generator/typescript/index.ts",
  "src/platform/hono/shared/index.ts",
  "src/generator/_expr/target.ts",
  "src/ir/lower/lower.ts",
  "test/system/frozen-emitters.lock.json",
  "test/system/frozen-output-lock-0.test.ts",
  "docs/ci-gating.md",
];

describe("frozen-scope decision", () => {
  it("fires on every path a re-mint rewrites", () => {
    for (const f of REMINT_PATHS) expect(touchesFrozenLock([f]), f).toBe(true);
    expect(
      decide({ event: "pull_request", labels: [], files: ["src/ir/x.ts", REMINT_PATHS[0]] }),
    ).toBe(true);
  });

  it("does not fire on a node-only or shared-seam change", () => {
    for (const f of NODE_ONLY_PATHS) expect(touchesFrozenLock([f]), f).toBe(false);
    expect(decide({ event: "pull_request", labels: ["area:node"], files: NODE_ONLY_PATHS })).toBe(
      false,
    );
  });

  it("fires on the run-frozen label, nightly and dispatch; never in the queue", () => {
    expect(decide({ event: "pull_request", labels: [FROZEN_LABEL], files: [] })).toBe(true);
    expect(decide({ event: "schedule", labels: [], files: [] })).toBe(true);
    expect(decide({ event: "workflow_dispatch", labels: [], files: [] })).toBe(true);
    expect(decide({ event: "merge_group", labels: [FROZEN_LABEL], files: REMINT_PATHS })).toBe(
      false,
    );
  });
});

/** Workflows whose every job exercises only frozen targets. */
const FROZEN_WORKFLOWS = [
  "dotnet-build.yml",
  "java-build.yml",
  "python-build.yml",
  "elixir-vanilla-build.yml",
  "corpus-elixir-build.yml",
  "behavioral-e2e-dapper.yml",
  "behavioral-e2e-dotnet.yml",
  "behavioral-e2e-elixir.yml",
  "behavioral-e2e-java.yml",
  "behavioral-e2e-python.yml",
  "behavioral-heex-ui-e2e.yml",
  "behavioral-ui-vue-e2e.yml",
  "generated-vue-build.yml",
  "generated-svelte-build.yml",
  "generated-angular-build.yml",
  "generated-feliz-build.yml",
  "generated-flutter-build.yml",
  "generated-vue-e2e.yml",
  "generated-svelte-e2e.yml",
  "generated-angular-e2e.yml",
  "dotnet-obs-e2e.yml",
  "java-obs-e2e.yml",
  "python-obs-e2e.yml",
  "elixir-vanilla-obs-e2e.yml",
  "dotnet-oidc-e2e.yml",
  "java-oidc-e2e.yml",
  "python-oidc-e2e.yml",
  "elixir-oidc-e2e.yml",
  "phoenix-ui-e2e.yml",
  "elixir-vanilla-vo-e2e.yml",
];

/** Job ids of a workflow with the lines of their block. */
function jobBlocks(src: string): Map<string, string> {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  const out = new Map<string, string>();
  let cur: string | undefined;
  for (const l of lines.slice(start + 1)) {
    const h = l.match(/^ {2}([A-Za-z_][\w-]*):\s*$/);
    if (h) {
      cur = h[1];
      out.set(cur, "");
    } else if (cur) out.set(cur, `${out.get(cur)}${l}\n`);
  }
  return out;
}

describe("frozen workflows are wired to the scope job", () => {
  for (const file of FROZEN_WORKFLOWS) {
    it(`${file}: scope job, nightly, no merge_group, no src paths`, () => {
      const src = read(file);
      const code = src
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .join("\n");
      expect(code).toMatch(/^ {2}schedule:/m);
      expect(code, "a frozen leg never runs in the merge queue").not.toMatch(/^ {2}merge_group:/m);
      expect(code, "the PR trigger carries no paths filter — the scope job decides").not.toMatch(
        /^ {4}paths:/m,
      );
      expect(code).toMatch(/^ {4}types: \[[^\]]*\blabeled\b[^\]]*\]/m);
      const jobs = jobBlocks(src);
      const scope = jobs.get("frozen-scope");
      expect(scope, `${file} has no frozen-scope job`).toBeDefined();
      expect(scope).toContain("uses: ./.github/workflows/frozen-scope.yml");
      for (const [id, body] of jobs) {
        // The `-passed` rollup aggregates jobs; only entry jobs carry the scope.
        const needsOther = /^ {4}needs: (?!frozen-scope\s*$)/m.test(body);
        if (id === "frozen-scope" || needsOther) continue;
        expect(body, `${file}: job ${id} must need frozen-scope`).toMatch(
          /^ {4}needs: frozen-scope/m,
        );
        expect(body, `${file}: job ${id} must gate on the scope output`).toContain(
          "if: needs.frozen-scope.outputs.run == 'true'",
        );
      }
    });
  }

  it("corpus-build scopes only its frozen cells and stays in the queue for the node cell", () => {
    const src = read("corpus-build.yml");
    const jobs = jobBlocks(src);
    expect(src).toMatch(/^ {2}merge_group:/m);
    expect(jobs.get("corpus-tsc")).not.toContain("frozen-scope");
    for (const id of ["corpus-dotnet", "corpus-dotnet-dapper", "corpus-java", "corpus-python"])
      expect(jobs.get(id), id).toContain("needs: frozen-scope");
    expect(src).toContain("test/system/frozen-output/**");
  });

  it("the scope workflow reads the label and runs the script", () => {
    const src = read("frozen-scope.yml");
    expect(src).toContain("workflow_call:");
    expect(src).toContain("node scripts/frozen-scope.mjs");
    expect(src).toContain("github.event.pull_request.labels");
  });
});

// ── Mixed matrices: a node cell beside frozen-backend cells ───────────────────
// A workflow that spans every backend cannot be skipped whole, so its `cells`
// job (scripts/ci-cells.mjs) picks the matrix: the node cells keep the
// workflow's own tier, the frozen cells follow `decide()` and so never run in
// the merge queue (Maven Central 429s on a frozen Java cell ejected unrelated
// queue entries).

const MIXED_WORKFLOWS = [
  "api-call-e2e.yml",
  "channels-e2e.yml",
  "tenancy-e2e.yml",
  "migration-evolution-e2e.yml",
  "timer-e2e.yml",
];
const FROZEN_BACKENDS = ["python", "java", "dotnet", "dotnet-dapper", "dapper", "elixir"];
const BACKEND_CELL = /"(?:backend|caller)":\s*"([\w-]+)"/;

/** Every matrix cell the workflow declares in a `CELLS:` JSON block. */
function declaredCells(src: string): { backend: string; frozen: boolean }[] {
  return src
    .split("\n")
    .map((l) => l.match(BACKEND_CELL))
    .flatMap((m, i) =>
      m ? [{ backend: m[1], frozen: src.split("\n")[i].includes('"frozen": true') }] : [],
    );
}

describe("mixed-matrix workflows select frozen cells through scope", () => {
  for (const file of MIXED_WORKFLOWS) {
    it(`${file}: frozen backends are scoped cells, node cells are not`, () => {
      const src = read(file);
      const code = src
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .join("\n");
      expect(code).toMatch(/^ {2}schedule:/m);
      expect(code).toContain("node scripts/ci-cells.mjs");
      const cells = declaredCells(code);
      expect(cells.length, "no cells declared").toBeGreaterThan(0);
      for (const c of cells)
        expect(c.frozen, `${file}: ${c.backend}`).toBe(FROZEN_BACKENDS.includes(c.backend));
      expect(
        cells.some((c) => !c.frozen),
        "the node cell stays",
      ).toBe(true);
      expect(code, "no static frozen matrix outside the cells job").not.toMatch(
        /^ {8}(?:backend|caller): \[/m,
      );
      expect(code).not.toMatch(/^ {10}- (?:backend|caller): /m);
      const jobs = jobBlocks(src);
      for (const [id, body] of jobs) {
        if (!/fromJSON\(needs\.cells\./.test(body)) continue;
        expect(body, `${file}: ${id} must need cells`).toMatch(/^ {4}needs: cells\s*$/m);
      }
      const rollup = [...jobs].find(([id]) => id.endsWith("-passed"));
      if (rollup)
        expect(rollup[1], "a failed cells job must fail the rollup").toMatch(/needs: \[cells,/);
    });
  }

  it("no workflow in the merge queue declares a static frozen-backend matrix cell", () => {
    // pairwise's compile cells sit behind an `if:` that excludes `merge_group`
    // (schedule / dispatch / `run-pairwise` only), so its trigger never runs them.
    const NOT_IN_QUEUE = new Set(["pairwise.yml"]);
    const offenders: string[] = [];
    for (const file of readdirSync(workflowsDir).filter(
      (f) => f.endsWith(".yml") && !NOT_IN_QUEUE.has(f),
    )) {
      const src = read(file);
      const code = src
        .split("\n")
        .filter((l) => !/^\s*#/.test(l))
        .join("\n");
      if (!/^ {2}merge_group:/m.test(code)) continue;
      for (const line of code.split("\n")) {
        const m = line.match(/^\s*(?:-\s*)?(?:backend|caller):\s*\[?\s*["']?([\w-]+)/);
        if (m && FROZEN_BACKENDS.includes(m[1]))
          offenders.push(`${file}: ${line.trim()} — a frozen cell in a queue workflow`);
      }
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("selectCells", () => {
  const cells = [{ backend: "node" }, { backend: "java", frozen: true }];
  const pick = (input: Record<string, unknown>) =>
    selectCells({
      eventLabel: "",
      labels: [],
      nodeLabel: "",
      frozenRun: false,
      cells,
      ...input,
    }).map((c: { backend: string }) => c.backend);

  it("merge_group runs the node cell only", () => {
    expect(pick({ event: "merge_group" })).toEqual(["node"]);
  });
  it("nightly and dispatch run every cell", () => {
    expect(pick({ event: "schedule", frozenRun: true })).toEqual(["node", "java"]);
  });
  it("a PR runs the frozen cell only when scope says so", () => {
    expect(pick({ event: "pull_request" })).toEqual(["node"]);
    expect(pick({ event: "pull_request", frozenRun: true })).toEqual(["node", "java"]);
  });
  it("a label-gated node cell needs its label; the frozen cell does not", () => {
    const base = { event: "pull_request", nodeLabel: "run-x", frozenRun: true };
    expect(pick(base)).toEqual(["java"]);
    expect(pick({ ...base, eventLabel: "run-x" })).toEqual(["node", "java"]);
    expect(pick({ ...base, labels: ["run-x"] })).toEqual(["node", "java"]);
  });
  it("strips the frozen marker from the emitted cells", () => {
    expect(
      JSON.stringify(
        selectCells({ event: "schedule", eventLabel: "", nodeLabel: "", frozenRun: true, cells }),
      ),
    ).not.toContain("frozen");
  });
});
