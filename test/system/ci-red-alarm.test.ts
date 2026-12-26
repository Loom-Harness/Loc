// The "main is red" alarm keeps two issues, and a failure of the reference pair
// must never land in the frozen one, where it would wait unseen.
import { describe, expect, it } from "vitest";
import {
  ISSUES,
  kindOfJob,
  kindsOfFailure,
  latestPerWorkflow,
} from "../../scripts/ci-red-alarm.mjs";
import { frameworkFacts, TARGET_FACTS } from "../../src/platform/target-facts.js";
import { PACK_FAMILY_FACTS } from "../../src/util/builtin-formats.js";

const failed = (...names: string[]) => names.map((name) => ({ name, conclusion: "failure" }));
const kinds = (workflow: string, ...names: string[]) => [
  ...kindsOfFailure(workflow, failed(...names)).keys(),
];

describe("which issue a failed job belongs to", () => {
  it("follows the frozen fact of every backend, framework and design pack", () => {
    const targets = [
      ...Object.entries(TARGET_FACTS).filter(([name]) => name !== "web"),
      ...["react", "vue", "svelte", "angular"].map((f) => [f, frameworkFacts(f)] as const),
      ...Object.entries(PACK_FAMILY_FACTS),
    ];
    expect(targets.length).toBeGreaterThan(15);
    for (const [name, facts] of targets) {
      const want = facts?.frozen ? "frozen" : "reference";
      expect(kindOfJob("Some gate", `leg (${name})`), name).toBe(want);
    }
  });

  it.each([
    ["Pairwise combination corpus", "compile oracle (node, 0/2)"],
    ["Pairwise combination corpus", "generation sweep (all crossings, 5 backends)"],
    ["Corpus compile gates", "corpus × tsc (Hono/node, 1/2)"],
    ["Behavioral e2e — node/Hono (MikroORM)", "behavioral-mikroorm"],
    ["Tenancy isolation (runtime e2e)", "tenancy-e2e (node / flat)"],
    ["Generated React TSX build", "react build (selected examples × packs)"],
    ["Shell parity e2e", "shell landmarks — spa"],
    ["Tests + coverage", "coverage (nightly)"],
    ["TypeScript (Hono) build verification", "build-generated-ts"],
  ])("%s / %s is the reference pair's or shared", (workflow, job) => {
    expect(kindOfJob(workflow, job)).toBe("reference");
  });

  it.each([
    ["Pairwise combination corpus", "compile oracle (python)"],
    ["Corpus compile gates", "corpus × dotnet (Dapper)"],
    ["Kubernetes cluster e2e (kind)", "k8s-smoke (phoenix-vanilla)"],
    ["Frontend full-stack e2e (nightly, no docker)", "flutter-auth → real Hono backend"],
    ["Java build verification", "build-generated-java"],
    ["API call (typed in-system call runtime e2e)", "api-call-e2e (caller=dotnet)"],
  ])("%s / %s is a frozen target's", (workflow, job) => {
    expect(kindOfJob(workflow, job)).toBe("frozen");
  });
});

describe("which issues a failed run is reported on", () => {
  it("both, when a job of each kind failed", () => {
    expect(
      kinds("Pairwise combination corpus", "compile oracle (elixir)", "compile oracle (node, 1/2)"),
    ).toEqual(["frozen", "reference"]);
  });

  it("only the frozen one, although the workflow's rollup failed with it", () => {
    expect(
      kinds("Corpus compile gates", "corpus × python (FastAPI)", "corpus-build-passed"),
    ).toEqual(["frozen"]);
  });

  it("the reference one when nothing says which job failed", () => {
    expect(kinds("Corpus compile gates")).toEqual(["reference"]);
    expect(kinds("Corpus compile gates", "corpus-build-passed")).toEqual(["reference"]);
    expect(kinds("Java build verification")).toEqual(["reference"]);
  });

  it("jobs that passed or were skipped do not count", () => {
    const jobs = [
      { name: "compile oracle (node, 0/2)", conclusion: "success" },
      { name: "schema-load oracle", conclusion: "skipped" },
      { name: "compile oracle (python)", conclusion: "timed_out" },
    ];
    expect([...kindsOfFailure("Pairwise combination corpus", jobs).keys()]).toEqual(["frozen"]);
  });

  it("the two issues have labels of their own", () => {
    expect(ISSUES.reference.label).toBe("ci-red");
    expect(ISSUES.frozen.label).not.toBe(ISSUES.reference.label);
  });
});

it("a workflow's newest run is the one that counts", () => {
  const run = (workflow_id: number, created_at: string) => ({ workflow_id, created_at });
  const newest = run(1, "2026-12-26T03:00:00Z");
  const other = run(2, "2026-12-25T03:00:00Z");
  expect(latestPerWorkflow([run(1, "2026-12-25T03:00:00Z"), newest, other])).toEqual([
    newest,
    other,
  ]);
});
