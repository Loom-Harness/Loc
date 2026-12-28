// How the workflows use `queue-same-tree.yml` (docs/ci-gating.md, "The same tree is
// not tested twice").  GitHub skips the jobs behind a job that failed or was
// skipped, and the `-passed` rollups count a skip as a pass, so a caller wired
// carelessly would put untested trees on `main` whenever the decider broke.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIR = ".github/workflows";
const DECIDER = "queue-same-tree.yml";
const read = (f: string) => readFileSync(`${DIR}/${f}`, "utf8");

/** Workflow → the jobs that wait for the decision, and the rollup over them. */
const CALLERS: Record<string, { jobs: string[]; rollup?: string }> = {
  "test.yml": { jobs: ["test", "corpus", "lint"], rollup: "tests-passed" },
  "behavioral-e2e.yml": { jobs: ["behavioral"], rollup: "behavioral-passed" },
  "corpus-build.yml": { jobs: ["corpus-tsc"], rollup: "corpus-build-passed" },
  "generated-react-build.yml": { jobs: ["build"], rollup: "generated-react-build-passed" },
  "migration-evolution-e2e.yml": { jobs: ["cells"], rollup: "migration-evolution-e2e-passed" },
  "hono-build.yml": { jobs: ["build-generated-ts"] },
  "conformance-parity.yml": { jobs: ["parity"] },
  "schema-load.yml": { jobs: ["schema-load"] },
  "pairwise.yml": { jobs: ["generation"] },
};

/** Gates whose only full run is the queue: the PR never proved their tree. */
const NEVER = [
  "tenancy-e2e.yml",
  "channels-e2e.yml",
  "api-call-e2e.yml",
  "auth-oidc-compose-e2e.yml",
];

/** Job id → its block, comment lines left out. */
function jobs(file: string): Map<string, string> {
  const src = read(file)
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  const body = src.slice(src.indexOf("\njobs:\n") + "\njobs:".length);
  const out = new Map<string, string>();
  for (const part of body.split(/\n(?= {2}[A-Za-z_][\w-]*:\n)/)) {
    const id = /^\s*([\w-]+):\n/.exec(part)?.[1];
    if (id) out.set(id, part);
  }
  return out;
}

const field = (job: string | undefined, name: string) =>
  new RegExp(`^ {4}${name}: (.*)$`, "m").exec(job ?? "")?.[1];

it("exactly these workflows call the decider, and the queue-only gates never do", () => {
  const calling = readdirSync(DIR).filter((f) => f !== DECIDER && read(f).includes(DECIDER));
  expect(calling.sort()).toEqual(Object.keys(CALLERS).sort());
  for (const f of NEVER) expect(read(f), f).not.toContain("same-tree");
});

describe.each(Object.entries(CALLERS))("%s", (file, { jobs: waiting, rollup }) => {
  const all = jobs(file);

  it("asks about itself, in the queue only, and about a job it has", () => {
    const ask = all.get("same-tree")!;
    expect(field(ask, "if")).toBe("github.event_name == 'merge_group'");
    expect(ask).toContain(`      workflow: ${file}\n`);
    const name = /^ {6}job: '(.+)'$/m.exec(ask)![1]!.replace(/\*$/, "");
    const names = [...all].map(([id, j]) => field(j, "name") ?? id);
    // A matrix name holds an expression: compare what stands before it.
    const same = (n: string) => {
      const fixed = n.split("${{")[0]!;
      return n === fixed ? n === name : name.startsWith(fixed) || fixed.startsWith(name);
    };
    expect(names.some(same), `no job of ${file} is called "${name}"`).toBe(true);
  });

  it("each waiting job runs unless the answer is an explicit 'true'", () => {
    const behind = [...all].filter(([, j]) => field(j, "needs") === "same-tree").map(([id]) => id);
    expect(behind.sort()).toEqual([...waiting].sort());
    for (const id of waiting) {
      const cond = field(all.get(id), "if") ?? "";
      // Without a status function a failed or skipped `same-tree` skips the job.
      expect(cond, id).toContain("!cancelled() &&");
      expect(cond, id).toMatch(/&& needs\.same-tree\.outputs\.skip != 'true' \}\}$/);
    }
  });

  it("a job further behind does not inherit the skip of `same-tree` on a PR", () => {
    for (const [id, j] of all) {
      const needs = field(j, "needs") ?? "";
      if (!waiting.some((w) => needs === w)) continue;
      expect(field(j, "if"), id).toContain("!cancelled() &&");
    }
  });

  it.runIf(rollup)("the rollup accepts a skip only with the proof", () => {
    const j = all.get(rollup!)!;
    expect(field(j, "needs")).toContain("same-tree");
    const conditions = [...j.matchAll(/^ {8}if: (.*)$/gm)].map((m) => m[1]!);
    const guarded = conditions.some(
      (c) =>
        c.startsWith(
          "github.event_name == 'merge_group' && needs.same-tree.outputs.skip != 'true'",
        ) || c === "github.event_name != 'merge_group' || needs.same-tree.outputs.skip != 'true'",
    );
    expect(guarded, conditions.join("\n")).toBe(true);
  });
});

it("the decider's answer is what its script wrote, or nothing", () => {
  const yml = read(DECIDER);
  expect(yml).toContain("value: ${{ jobs.decide.outputs.skip }}");
  expect(yml).toContain("skip: ${{ steps.decide.outputs.skip }}");
  // Both steps may fail without failing the job; nothing else may.
  expect(yml.match(/^ {8}continue-on-error: true$/gm)).toHaveLength(2);
  expect(yml.match(/^\s*continue-on-error:/gm)).toHaveLength(2);
});
