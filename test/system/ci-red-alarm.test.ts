// The "main is red" alarm keeps two issues, and a failure of the reference pair
// must never land in the frozen one, where it would wait unseen.
import { describe, expect, it } from "vitest";
import {
  alarm,
  ISSUES,
  kindOfJob,
  kindsOfFailure,
  latestPerWorkflow,
  stacksOf,
  UNWATCHED,
  withTimeouts,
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

const NOW = Date.parse("2026-12-27T12:00:00Z");
const JAVA = "Behavioral e2e — Java (Spring Boot + JPA)";
const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString().replace(".000", "");

interface Job {
  name: string;
  conclusion: string;
  started_at?: string;
  completed_at?: string;
}
let ids = 100;
const finished = (name: string, conclusion: string, jobs: Job[] = [], ago = 60) => {
  const id = ids++;
  return {
    id,
    name,
    conclusion,
    jobs,
    workflow_id: id,
    path: `.github/workflows/${id}.yml`,
    head_sha: "0123456789abcdef",
    html_url: `https://github.com/o/r/actions/runs/${id}`,
    created_at: minutesAgo(ago + 30),
    updated_at: minutesAgo(ago),
  };
};
type Run = ReturnType<typeof finished>;
interface Issue {
  number: number;
  label: string;
  body: string;
  comments: string[];
  state: string;
  created_at: string;
}

/** GitHub as the alarm sees it: `runs` are main's nightlies, `issues` what is open. */
function repo(
  runs: Run[],
  issues: Partial<Issue>[] = [],
  workflow = "timeout-minutes: 80\n",
  log = "",
) {
  const all: Issue[] = issues.map((i, n) => ({
    number: n + 1,
    label: "ci-red",
    body: "",
    comments: [],
    state: "open",
    created_at: minutesAgo(600),
    ...i,
  }));
  const reads: string[] = [];
  const call = async (path: string, init?: { method: string; json: unknown }): Promise<unknown> => {
    const url = new URL(path, "http://x");
    const q = url.searchParams;
    const issue = all.find((i) => i.number === Number(/^\/issues\/(\d+)/.exec(path)?.[1]));
    const json = init?.json as Record<string, never> | undefined;
    if (init?.method === "PATCH") return Object.assign(issue!, json);
    if (init && issue) return issue.comments.push(json!.body);
    if (init) {
      const { body, labels } = json as unknown as { body: string; labels: string[] };
      return all.push({ ...repoIssue, number: all.length + 1, label: labels[0]!, body });
    }
    reads.push(path);
    if (issue) return issue.comments.map((body) => ({ body }));
    if (url.pathname === "/issues")
      return all.filter((i) => i.state === "open" && i.label === q.get("labels"));
    if (url.pathname === "/actions/runs")
      return { workflow_runs: q.get("event") === "schedule" ? runs : [] };
    if (url.pathname.startsWith("/contents/"))
      return { content: Buffer.from(workflow).toString("base64") };
    if (url.pathname.endsWith("/logs")) return log;
    const run = runs.find((r) => url.pathname === `/actions/runs/${r.id}/jobs`);
    if (!run) throw new Error(`unexpected read ${path}`);
    return { jobs: run.jobs };
  };
  const text = (label: string) =>
    all
      .filter((i) => i.label === label)
      .flatMap((i) => [i.body, ...i.comments])
      .join("\n");
  return { call, all, reads, text };
}
const repoIssue = { comments: [], state: "open", created_at: minutesAgo(0) };
const green = finished("Schema load (emitted DDL)", "success");
const bad = (name: string): Job => ({ name, conclusion: "failure" });

describe("the catch-up", () => {
  it("a green run reports a red one whose event never came, on a new issue if none is open", async () => {
    const sast = finished("SAST over generated auth + tenancy", "failure", [bad("sast")]);
    const gh = repo([green, sast]);
    await alarm("recovered", green, { call: gh.call, now: NOW });
    expect(gh.text("ci-red")).toContain(sast.html_url);
    expect(gh.text("ci-red")).toContain("`sast`");
    expect(gh.all).toHaveLength(1);
    // The next run finds it named: no second line, and no reading of its jobs.
    gh.reads.length = 0;
    const before = gh.text("ci-red");
    await alarm("recovered", green, { call: gh.call, now: NOW });
    expect(gh.text("ci-red")).toBe(before);
    expect(gh.reads.filter((r) => r.includes("/jobs"))).toEqual([]);
    expect(gh.all[0]!.state).toBe("open");
  });

  it("a red run reports itself once, and the missed one with it", async () => {
    const missed = finished("Schemathesis contract fuzzing", "failure", [bad("fuzz (java)")]);
    const own = finished("Playground e2e", "failure", [bad("playground")]);
    const gh = repo([own, missed]);
    await alarm("red", own, { call: gh.call, now: NOW });
    expect(gh.text("ci-red").split(own.html_url)).toHaveLength(2);
    expect(gh.text("ci-red")).not.toContain(missed.html_url);
    expect(gh.text("ci-red-frozen")).toContain(missed.html_url);
  });

  it("leaves a run that has just finished to its own event, and keeps the issue open for it", async () => {
    const fresh = finished("Playground e2e", "failure", [bad("playground")], 3);
    const gh = repo([green, fresh], [{}]);
    await alarm("recovered", green, { call: gh.call, now: NOW });
    expect(gh.text("ci-red")).not.toContain(fresh.html_url);
    expect(gh.all[0]!.state).toBe("open");
  });

  it("a longer run id is not a mention of a shorter one", async () => {
    const sast = finished("SAST over generated auth + tenancy", "failure", [bad("sast")]);
    const gh = repo([green, sast], [{ body: `[run](${sast.html_url}7)` }]);
    await alarm("recovered", green, { call: gh.call, now: NOW });
    expect(gh.all[0]!.comments).toHaveLength(1);
  });

  it("counts a job cut off by its own time limit, and no other cancelled run", async () => {
    const cancelled = (name: string, minutes: number) =>
      finished(name, "cancelled", [
        {
          name: "leg",
          conclusion: "cancelled",
          started_at: minutesAgo(200),
          completed_at: minutesAgo(200 - minutes),
        },
      ]);
    const cutOff = cancelled(JAVA, 80.3);
    const stopped = cancelled("Playground e2e", 35);
    const gh = repo([green, cutOff, stopped]);
    await alarm("recovered", green, { call: gh.call, now: NOW });
    expect(gh.text("ci-red-frozen")).toContain(`**${JAVA}** ran into its time limit`);
    expect(gh.text("ci-red")).toBe("");
  });

  it("ignores a failure from before the window, and lets the issue close", async () => {
    const day = 24 * 60;
    const old = finished("Conformance parity (per-PR)", "failure", [bad("parity")], 15 * day);
    const gh = repo([green, old], [{ body: `[run](${old.html_url})` }]);
    await alarm("recovered", green, { call: gh.call, now: NOW });
    expect(gh.text("ci-red").split(old.html_url)).toHaveLength(2);
    expect(gh.all[0]!.state).toBe("closed");
    // A weekly gate's last run still counts.
    const weekly = finished("Quality delta (weekly)", "failure", [bad("delta")], 8 * day);
    const other = repo([green, weekly]);
    await alarm("recovered", green, { call: other.call, now: NOW });
    expect(other.text("ci-red")).toContain(weekly.html_url);
  });

  it("leaves out the sweeps that are no signal about main", async () => {
    const sweep = { ...finished("PR gate", "failure"), path: ".github/workflows/pr-gate.yml" };
    const gh = repo([green, sweep]);
    await alarm("recovered", green, { call: gh.call, now: NOW });
    expect(UNWATCHED).toContain("pr-gate.yml");
    expect(gh.all).toEqual([]);
  });

  describe("a job that runs every backend", () => {
    const fail = (stack: string) =>
      `2026-12-29T11:30:00Z \u001b[41m FAIL \u001b[49m unit test/e2e/e2e.test.ts > e2e > the ${stack} stack > ${stack}: the UI suites`;
    const shared = " FAIL  unit test/e2e/e2e.test.ts > e2e > the stacks answer alike";

    it("is split by the stacks its log names; anything else counts as the whole job", () => {
      expect(stacksOf("full", [fail("dotnet"), fail("dotnet"), fail("node")].join("\n"))).toEqual([
        "full (dotnet)",
        "full (node)",
      ]);
      expect(stacksOf("full", `${fail("java")}\n${shared}`)).toEqual(["full (java)", "full"]);
      expect(stacksOf("full", "##[error]The operation was canceled.")).toEqual(["full"]);
    });

    const night = async (log: string) => {
      const full = finished("Conformance full (nightly)", "failure", [bad("full")]);
      const gh = repo([green, full], [], undefined, log);
      await alarm("recovered", green, { call: gh.call, now: NOW });
      return gh.all.map((i) => i.label).sort();
    };

    it("reports frozen stacks on the frozen issue, and node or an unknown failure on the other", async () => {
      expect(await night([fail("dotnet"), fail("elixir")].join("\n"))).toEqual(["ci-red-frozen"]);
      expect(await night([fail("dotnet"), fail("node")].join("\n"))).toEqual([
        "ci-red",
        "ci-red-frozen",
      ]);
      expect(await night(shared)).toEqual(["ci-red"]);
      expect(await night("")).toEqual(["ci-red"]);
    });
  });

  it("closes each issue that no latest run fails in, and only that one", async () => {
    const fuzz = finished("Schemathesis contract fuzzing", "failure", [bad("fuzz (java)")]);
    const gh = repo([green, fuzz], [{}, { label: "ci-red-frozen" }]);
    await alarm("recovered", green, { call: gh.call, now: NOW });
    expect(gh.all.map((i) => i.state)).toEqual(["closed", "open"]);
    expect(gh.text("ci-red")).toContain("Green again");
  });
});

it("a time limit is told from the workflow's own numbers", () => {
  const job = (seconds: number) => ({
    name: "leg",
    conclusion: "cancelled",
    started_at: "2026-12-27T10:00:00Z",
    completed_at: new Date(Date.parse("2026-12-27T10:00:00Z") + seconds * 1000).toISOString(),
  });
  const yml = "jobs:\n  a:\n    timeout-minutes: 5\n  b:\n    timeout-minutes: 80 # slow\n";
  const verdict = (seconds: number) => withTimeouts([job(seconds)], yml)[0]!.conclusion;
  expect([299, 300, 316, 390, 4799, 4816, 21_599, 21_620].map(verdict)).toEqual([
    // 21 600 s is GitHub's own limit, which no workflow writes down.
    "cancelled",
    "timed_out",
    "timed_out",
    "cancelled",
    "cancelled",
    "timed_out",
    "cancelled",
    "timed_out",
  ]);
});
