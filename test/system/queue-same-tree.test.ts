// The queue may skip a workflow only when the PR ran it, green, on the same tree.
// A wrong "skip" puts an untested tree on `main`, so this starts from one set of
// facts that allows it and shows that spoiling any single fact runs everything.
import { describe, expect, it } from "vitest";
import {
  answer,
  decide,
  type Facts,
  type Input,
  parseQueueRef,
} from "../../scripts/queue-same-tree.mjs";

const BASE = "b".repeat(40);
const HEAD = "a".repeat(40);
const OTHER = "c".repeat(40);
const REF = `refs/heads/gh-readonly-queue/main/pr-12-${BASE}`;

const gate = (over: object = {}) => ({
  status: "completed",
  conclusion: "success" as string | null,
  started_at: "2026-12-26T10:00:00Z",
  ...over,
});
const run = (over: object = {}) => ({
  id: 7,
  event: "pull_request",
  head_sha: HEAD,
  status: "completed",
  conclusion: "success" as string | null,
  created_at: "2026-12-26T10:00:00Z",
  ...over,
});
const job = (over: object = {}) => ({
  name: "tests passed",
  status: "completed",
  conclusion: "success" as string | null,
  ...over,
});

const PROVEN = {
  event: "merge_group",
  ref: REF,
  job: "tests passed",
  group: { sha: "9".repeat(40), tree: "t1", parents: [BASE, HEAD] },
  head: { sha: HEAD, tree: "t1", parents: [BASE] },
  pr: { number: 12, head: HEAD, base: "main" },
  baseInHead: true,
  retargeted: false,
  headPulls: [{ number: 12, base: "main" }],
  gates: [gate()],
  runs: [run()],
  jobs: [job()],
  jobsOf: 7,
} satisfies Facts;

const LATER = "2026-12-26T11:00:00Z";

it("skips when every fact is proven", () => {
  expect(decide(PROVEN)).toMatchObject({ skip: true });
});

describe("runs everything when", () => {
  const spoiled: [string, Partial<Facts>][] = [
    ["the event is a pull request", { event: "pull_request" }],
    ["the event is the nightly", { event: "schedule" }],
    ["the branch is not a queue branch", { ref: "refs/heads/main" }],

    ["the tree differs", { group: { ...PROVEN.group, tree: "t2" } }],
    ["the tree is unknown", { group: { ...PROVEN.group, tree: "" } }],
    ["the PR's head lacks the base", { baseInHead: false }],
    ["nobody could say whether it has the base", { baseInHead: undefined }],
    ["the group is built on another base", { group: { ...PROVEN.group, parents: [OTHER, HEAD] } }],
    ["the group merges another head", { group: { ...PROVEN.group, parents: [BASE, OTHER] } }],
    ["the group is a squash, not a merge", { group: { ...PROVEN.group, parents: [BASE] } }],
    ["the PR's head has moved", { pr: { ...PROVEN.pr, head: OTHER } }],
    ["the facts are another PR's", { pr: { ...PROVEN.pr, number: 13 } }],

    ["the PR targets another branch", { pr: { ...PROVEN.pr, base: "train" } }],
    ["the PR once targeted another branch", { retargeted: true }],
    ["nobody could say whether it was retargeted", { retargeted: undefined }],
    [
      "a second PR has the same head, against another branch",
      { headPulls: [...PROVEN.headPulls, { number: 13, base: "train" }] },
    ],
    [
      "a second PR has the same head, against main",
      { headPulls: [...PROVEN.headPulls, { number: 13, base: "main" }] },
    ],
    ["the head is listed for another PR only", { headPulls: [{ number: 13, base: "main" }] }],
    ["the head is listed against another branch", { headPulls: [{ number: 12, base: "train" }] }],
    ["the head is listed for no PR", { headPulls: [] }],

    ["pr-gate is missing", { gates: [] }],
    ["pr-gate was not read", { gates: undefined }],
    ["pr-gate is red", { gates: [gate({ conclusion: "failure" })] }],
    [
      "an older pr-gate evaluation is still running beside a newer green one",
      { gates: [gate({ status: "in_progress", conclusion: null }), gate({ started_at: LATER })] },
    ],
    ["pr-gate was cancelled", { gates: [gate({ conclusion: "cancelled" })] }],
    ["pr-gate is running", { gates: [gate({ status: "in_progress", conclusion: null })] }],
    [
      "a green pr-gate is being evaluated again",
      { gates: [gate(), gate({ status: "queued", conclusion: null, started_at: LATER })] },
    ],
    [
      "a green pr-gate turned red",
      { gates: [gate(), gate({ conclusion: "failure", started_at: LATER })] },
    ],

    ["the PR never ran this workflow", { runs: [] }],
    ["the runs were not read", { runs: undefined }],
    ["the run is another commit's", { runs: [run({ head_sha: OTHER })] }],
    ["the run is a merge-queue run", { runs: [run({ event: "merge_group" })] }],
    ["the run is a dispatch", { runs: [run({ event: "workflow_dispatch" })] }],
    ["the PR's run failed", { runs: [run({ conclusion: "failure" })] }],
    ["the PR's run was skipped (a draft)", { runs: [run({ conclusion: "skipped" })] }],
    ["the PR's run was cancelled", { runs: [run({ conclusion: "cancelled" })] }],
    ["a re-run is in progress", { runs: [run({ status: "in_progress", conclusion: null })] }],
    [
      "a second run is in progress beside a green one",
      { runs: [run(), run({ id: 8, status: "queued", conclusion: null, created_at: LATER })] },
    ],
    [
      "a newer run failed",
      { runs: [run(), run({ id: 8, conclusion: "failure", created_at: LATER })], jobsOf: 8 },
    ],
    ["the jobs are an older run's", { runs: [run(), run({ id: 8, created_at: LATER })] }],

    ["the job is missing from the run", { jobs: [job({ name: "lint" })] }],
    ["the jobs were not read", { jobs: undefined }],
    ["the job was skipped in a green run", { jobs: [job({ conclusion: "skipped" })] }],
    ["the job failed", { jobs: [job({ conclusion: "failure" })] }],
    ["one of two jobs of that name failed", { jobs: [job(), job({ conclusion: "failure" })] }],
  ];
  it.each(spoiled)("%s", (_what, over) => {
    const got = decide({ ...PROVEN, ...over } as Facts);
    expect(got.skip, got.why).toBe(false);
  });

  it("any single fact is absent", () => {
    for (const key of Object.keys(PROVEN) as (keyof Facts)[]) {
      const { [key]: _gone, ...rest } = PROVEN as Facts;
      expect(decide(rest as Facts).skip, key).toBe(false);
    }
  });
});

describe("a job name with a trailing *", () => {
  const shard = (i: number, over: object = {}) =>
    job({ name: `behavioral (shard ${i}/6)`, ...over });
  const ask = (jobs: Facts["jobs"]) => decide({ ...PROVEN, job: "behavioral (shard *", jobs }).skip;

  it("takes every job of the matrix, and all of them must have succeeded", () => {
    expect(ask([shard(0), shard(1), job({ name: "behavioral-passed" })])).toBe(true);
    expect(ask([shard(0), shard(1, { conclusion: "failure" })])).toBe(false);
    expect(ask([shard(0), shard(1, { conclusion: "skipped" })])).toBe(false);
  });

  it("is no proof when the matrix did not run", () => {
    expect(ask([job({ name: "behavioral-passed" })])).toBe(false);
  });
});

describe("reading the facts", () => {
  /** The API as `PROVEN` describes it. */
  const world = (over: Record<string, unknown> = {}) => {
    const commit = (c: { sha: string; tree: string; parents: readonly string[] }) => ({
      sha: c.sha,
      tree: { sha: c.tree },
      parents: c.parents.map((sha) => ({ sha })),
    });
    const paths: Record<string, unknown> = {
      [`/git/commits/${PROVEN.group.sha}`]: commit(PROVEN.group),
      [`/git/commits/${HEAD}`]: commit(PROVEN.head),
      "/pulls/12": { number: 12, head: { sha: HEAD }, base: { ref: "main" } },
      "/issues/12/events": [{ event: "ready_for_review" }],
      [`/commits/${HEAD}/pulls`]: [{ number: 12, base: { ref: "main" } }],
      [`/compare/${BASE}...${HEAD}`]: { merge_base_commit: { sha: BASE } },
      [`/commits/${HEAD}/check-runs`]: { check_runs: PROVEN.gates },
      "/actions/workflows/test.yml/runs": { workflow_runs: PROVEN.runs },
      "/actions/runs/7/jobs": { jobs: PROVEN.jobs },
      ...over,
    };
    const asked: string[] = [];
    const get = async (path: string) => {
      const key = path.split("?")[0]!;
      asked.push(key);
      const body = paths[key];
      if (body instanceof Error) throw body;
      if (body === undefined) throw new Error(`404 ${path}`);
      return body;
    };
    const input: Input = {
      event: "merge_group",
      ref: REF,
      sha: PROVEN.group.sha,
      workflow: "test.yml",
      job: "tests passed",
      get,
    };
    return { input, asked, paths };
  };

  it("the proven world skips", async () => {
    const { input, asked, paths } = world();
    expect(await answer(input)).toMatchObject({ skip: true });
    // Each path is read, so the error cases below reach every request.
    expect([...new Set(asked)].sort()).toEqual(Object.keys(paths).sort());
  });

  it("an API error on any request runs everything", async () => {
    const keys = Object.keys(world().paths);
    expect(keys.length).toBe(9);
    for (const key of keys) {
      const got = await answer(world({ [key]: new Error(`500 ${key}`) }).input);
      expect(got, key).toMatchObject({ skip: false });
      expect(got.why).toContain("could not read the facts");
    }
  });

  it("an answer of the wrong shape on any request runs everything", async () => {
    for (const key of Object.keys(world().paths)) {
      expect(await answer(world({ [key]: {} }).input), key).toMatchObject({ skip: false });
      expect(await answer(world({ [key]: null }).input), key).toMatchObject({ skip: false });
    }
  });

  it("a head that lacks the base runs everything", async () => {
    const got = await answer(
      world({ [`/compare/${BASE}...${HEAD}`]: { merge_base_commit: { sha: OTHER } } }).input,
    );
    expect(got).toMatchObject({ skip: false, why: "the PR's head does not contain the base" });
  });

  it("a retargeted PR runs everything, on whichever page its event is", async () => {
    const filler = Array.from({ length: 100 }, () => ({ event: "labeled" }));
    const { input } = world();
    const get = async (path: string) => {
      if (!path.startsWith("/issues/12/events")) return input.get(path);
      return path.endsWith("page=1") ? filler : [{ event: "base_ref_changed" }];
    };
    expect(await answer({ ...input, get })).toMatchObject({ skip: false });
    const calm = async (path: string) =>
      path.startsWith("/issues/12/events") && path.endsWith("page=1") ? filler : input.get(path);
    expect(await answer({ ...input, get: calm })).toMatchObject({ skip: true });
  });

  it("asks nothing outside the queue", async () => {
    const { input, asked } = world();
    expect(await answer({ ...input, event: "pull_request" })).toMatchObject({ skip: false });
    expect(asked).toEqual([]);
  });
});

it("reads the PR and base off a queue branch, and off nothing else", () => {
  expect(parseQueueRef(REF)).toEqual({ pr: 12, base: BASE });
  expect(parseQueueRef(`gh-readonly-queue/release/pr-12-${BASE}`)).toBeNull();
  expect(parseQueueRef("refs/heads/gh-readonly-queue/main/pr-12-abc")).toBeNull();
  expect(parseQueueRef(undefined)).toBeNull();
});
