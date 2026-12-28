// Pins the decision core of scripts/pr-gate.mjs (v2, event-driven) — the
// aggregate required check that substitutes for a merge queue on this
// personal-account repo (docs/ci-gating.md).  The gate's claim is "any
// triggered red blocks, path-skipped is fine, pending is never green, and
// every workflow completion re-evaluates"; each arm below is the
// seeded-defect proof for one clause.
//
// The second half pins pr-gate.yml's `workflow_run.workflows` list against
// the real workflow inventory: a workflow missing from that list completes
// WITHOUT re-evaluating the gate, so a PR can stick at in_progress until an
// unrelated event — the v2 equivalent of v1's silent-timeout class.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  API_MAX_ATTEMPTS,
  apiFetch,
  CONFLICT_SUMMARY,
  currentGateState,
  dispatchSuccessor,
  evaluate,
  evaluateOnce,
  evaluateSha,
  existingGateRunId,
  fetchCheckRuns,
  GATE_WORKFLOW,
  HANDOFF_MAX,
  isRetryableStatus,
  latestPerName,
  liveRuns,
  publishCheck,
  readSnapshot,
  reconcileTargets,
  retryDelayMs,
  SELF_NAMES,
  shouldHandOff,
  shouldWatchTail,
  sweepShouldPost,
  TAIL_BUDGET_MS,
  TAIL_PENDING_MAX,
  TAIL_POLL_MS,
  verdict,
  watchdogShouldPost,
  watchTail,
  // @ts-expect-error — plain-JS module with no declaration file, so its
  // bindings are `any`.  The runtime shape is pinned by the assertions below;
  // the real fix is a `scripts/pr-gate.d.mts`, which lives outside this
  // packet's fence (handed off in wave-c4-4b).  If one lands, this directive
  // goes unused and TS2578 says so.
} from "../../scripts/pr-gate.mjs";
import { nameOfPattern } from "../_helpers/workflow-name-pattern.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const workflowsDir = path.join(repoRoot, ".github/workflows");

interface CheckRun {
  id?: number;
  name: string;
  status: string;
  conclusion: string | null;
  suite?: number;
}

const run = (name: string, status: string, conclusion: string | null = null): CheckRun => ({
  name,
  status,
  conclusion,
});

const green = (name: string): CheckRun => run(name, "completed", "success");

const evalRuns = (runs: CheckRun[]) => evaluate(runs, SELF_NAMES);

/** The answer to "which workflow runs are open on this SHA?": none. */
const noOpenRuns = () =>
  ({ ok: true, status: 200, json: async () => ({ workflow_runs: [] }) }) as unknown as Response;

describe("evaluate — one snapshot's classification", () => {
  it("passes success, neutral and skipped; fails failure and cancelled", () => {
    const { failed, pending } = evalRuns([
      green("a"),
      run("b", "completed", "neutral"),
      run("c", "completed", "skipped"),
      run("d", "completed", "failure"),
      run("e", "completed", "cancelled"),
    ]);
    expect(pending).toEqual([]);
    expect(failed).toEqual(["d", "e"]);
  });

  it("fails closed on a conclusion it has never heard of", () => {
    expect(evalRuns([run("x", "completed", "some_future_conclusion")]).failed).toEqual(["x"]);
    expect(evalRuns([run("y", "completed", null)]).failed).toEqual(["y"]);
  });

  it("excludes only its own check names — a FAILING pr-gate run is not self-fulfilling", () => {
    // Both the API-posted check (`pr-gate`) and the eval job's own check
    // (`pr-gate-eval`, cancelled by per-SHA concurrency collapses) must be
    // invisible to the verdict.
    const { total, failed } = evalRuns([
      run("pr-gate", "completed", "failure"),
      run("pr-gate-eval", "completed", "cancelled"),
      green("a"),
    ]);
    expect(total).toBe(1);
    expect(failed).toEqual([]);
  });

  it("reports queued and in_progress runs as pending", () => {
    const { pending } = evalRuns([run("a", "queued"), run("b", "in_progress"), green("c")]);
    expect(pending).toEqual(["a", "b"]);
  });
});

// The stale-suite bug (observed on #2467 and #2477, 2026-08-10).  Both PRs sat
// permanently red with EVERY component check green, because a SHA can carry
// more than one check suite and the API's `filter=latest` only dedupes WITHIN
// one.  The trigger is the flow CLAUDE.md prescribes: open a draft, then mark
// it ready.  The ready-flip fires a second event on the SAME head SHA, the new
// suite's `cancel-in-progress` kills the draft suite mid-flight, and the gate's
// fail-closed "cancelled counts as FAILED" rule then reads the corpse.
//
// It is unrecoverable by design-of-the-bug: the cancelled run never changes, so
// every re-evaluation and every sweep re-derives the same red.  Only a
// force-push to a fresh SHA cleared it, which is why it has to be fixed here
// rather than worked around per PR.
describe("latestPerName — a SHA can carry more than one check suite", () => {
  it("keeps the newest run per name, dropping a superseded suite's corpse", () => {
    const collapsed = latestPerName([
      { id: 1, name: "build", status: "completed", conclusion: "cancelled" },
      { id: 2, name: "build", status: "completed", conclusion: "success" },
    ]);
    expect(collapsed).toEqual([
      { id: 2, name: "build", status: "completed", conclusion: "success" },
    ]);
  });

  it("is order-independent — the corpse loses whichever way the API lists it", () => {
    // The API does not promise an order, so the fix cannot rely on one.
    const newest = { id: 2, name: "build", status: "completed", conclusion: "success" };
    const corpse = { id: 1, name: "build", status: "completed", conclusion: "cancelled" };
    expect(latestPerName([newest, corpse])).toEqual([newest]);
    expect(latestPerName([corpse, newest])).toEqual([newest]);
  });

  it("still lets a genuinely failed NEWEST run condemn the SHA", () => {
    // The point is not "ignore cancellations" — it is "read the live suite".
    // A re-run that fails after an earlier success must still fail closed.
    const { failed } = evalRuns([
      { id: 1, name: "build", status: "completed", conclusion: "success" },
      { id: 2, name: "build", status: "completed", conclusion: "failure" },
    ]);
    expect(failed).toEqual(["build"]);
  });

  it("does not double-count a name across suites in the total", () => {
    const { total } = evalRuns([
      { id: 1, name: "build", status: "completed", conclusion: "cancelled" },
      { id: 2, name: "build", status: "completed", conclusion: "success" },
    ]);
    expect(total).toBe(1);
  });

  it("REGRESSION: the draft-then-ready SHA is green, not permanently red", () => {
    // The exact shape of #2477: a draft suite cancelled wholesale by the
    // ready-flip, and a live suite in which everything passed.  Before the fix
    // this returned `failure` naming all three, and no later event could undo
    // it.  This is the assertion that fails if the dedupe is reverted.
    const draftSuite: CheckRun[] = [
      { id: 10, name: "tests passed", status: "completed", conclusion: "cancelled" },
      { id: 11, name: "pages-passed", status: "completed", conclusion: "cancelled" },
      { id: 12, name: "flutter-build", status: "completed", conclusion: "cancelled" },
    ];
    const liveSuite: CheckRun[] = [
      { id: 20, name: "tests passed", status: "completed", conclusion: "success" },
      { id: 21, name: "pages-passed", status: "completed", conclusion: "success" },
      { id: 22, name: "flutter-build", status: "completed", conclusion: "success" },
    ];
    expect(verdict(evalRuns([...draftSuite, ...liveSuite]))).toEqual({
      state: "success",
      summary: "all 3 triggered check(s) passed",
    });
  });

  it("reads the gate's OWN state from the newest posting too", () => {
    // `pr-gate` posts a fresh check run per evaluation, so a busy SHA carries
    // many.  A bare `find` answered from whichever the API listed first, which
    // made the sweep's has-this-changed comparison a coin flip.
    expect(
      currentGateState([
        { id: 1, name: "pr-gate", status: "completed", conclusion: "failure" },
        { id: 2, name: "pr-gate", status: "completed", conclusion: "success" },
      ]),
    ).toBe("success");
  });
});

// ---------------------------------------------------------------------------
// #2787 — the corpse that `latestPerName` could not reach.
//
// `latestPerName` collapses by NAME, so it rescues a SHA only once the live
// suite has materialised a run of that name.  The four `*-passed` rollups sit
// behind a dynamic matrix (`configure` emits it, the rollup `needs:` it), and
// GitHub does not create the rollup job until `configure` runs.  On a saturated
// pool nothing on the live suite had started in ~3h, so the superseded suite's
// cancelled corpse was the ONLY bearer of each name and the fail-closed rule
// condemned a SHA on which nothing had failed:
//
//   pr-gate: check(s) failed: corpus-elixir-build-passed, pages-passed,
//            elixir-vanilla-build-passed, corpus-build-passed
//   ...against 12 queued / 11 skipped / 4 cancelled / 2 pending / 0 failure.
//
// The MUTATION PROOF the fix owes: reverting `liveRuns` (or its call in
// `evaluate`) turns the first case below back into `failed: [rollup]`.  The
// three that follow are the controls — each one is a way the narrow rule could
// have been written too wide, and each must still fail closed.
// ---------------------------------------------------------------------------
describe("liveRuns — a superseded suite's corpse is not a verdict", () => {
  /** The motivating SHA, minimised: suite 1 cancelled, suite 2 live, and the
   *  rollup name exists ONLY in the dead suite. */
  const supersededSHA: CheckRun[] = [
    { id: 1, suite: 1, name: "corpus-build-passed", status: "completed", conclusion: "cancelled" },
    { id: 2, suite: 1, name: "test", status: "completed", conclusion: "cancelled" },
    { id: 3, suite: 2, name: "test", status: "queued", conclusion: null },
  ];

  it("a corpse-only name goes PENDING, not FAILED", () => {
    const { failed, pending, total } = evalRuns(supersededSHA);
    expect(failed).toEqual([]);
    // The rollup stops reporting entirely — the live suite owns that answer,
    // whether or not it has created a job of that name yet.
    expect(total).toBe(1);
    expect(pending).toEqual(["test"]);
    expect(verdict({ total, pending, failed }).state).toBe("pending");
  });

  it("CONTROL — a genuinely failed check still fails, corpses or not", () => {
    const { failed } = evalRuns([
      ...supersededSHA,
      { id: 4, suite: 2, name: "lint", status: "completed", conclusion: "failure" },
    ]);
    expect(failed).toEqual(["lint"]);
  });

  it("CONTROL — a superseded suite's genuine FAILURE is not laundered", () => {
    // It ran and it failed before its suite was cancelled.  Only `cancelled`
    // is a non-verdict; a `failure` is a verdict whatever happened next.
    const { failed } = evalRuns([
      { id: 1, suite: 1, name: "build", status: "completed", conclusion: "failure" },
      { id: 2, suite: 2, name: "test", status: "queued", conclusion: null },
    ]);
    expect(failed).toEqual(["build"]);
  });

  it("CONTROL — a cancelled run in the NEWEST suite still fails", () => {
    const { failed } = evalRuns([
      { id: 1, suite: 1, name: "build", status: "completed", conclusion: "success" },
      { id: 2, suite: 2, name: "build", status: "completed", conclusion: "cancelled" },
    ]);
    expect(failed).toEqual(["build"]);
  });

  it("CONTROL — corpses with NO newer suite present still fail", () => {
    // Nothing to defer to: deferring here would be inventing a live suite.
    const { failed } = evalRuns([
      { id: 1, suite: 1, name: "build", status: "completed", conclusion: "cancelled" },
      { id: 2, suite: 1, name: "test", status: "completed", conclusion: "cancelled" },
    ]);
    expect(failed).toEqual(["build", "test"]);
  });

  it("CONTROL — a cancelled run whose workflow has no newer suite still fails", () => {
    // Every workflow is its own check suite.  Suite 9 is a DIFFERENT workflow
    // (no name in common with suite 1) that happens to be newer; it must not
    // launder suite 1's cancelled `heavy-e2e`.
    const runs: CheckRun[] = [
      { id: 1, suite: 1, name: "heavy-e2e", status: "completed", conclusion: "cancelled" },
      { id: 2, suite: 1, name: "heavy-e2e-prep", status: "completed", conclusion: "success" },
      { id: 3, suite: 9, name: "lint", status: "completed", conclusion: "success" },
    ];
    expect(liveRuns(runs)).toEqual(runs);
    const { failed } = evalRuns(runs);
    expect(failed).toEqual(["heavy-e2e"]);
    expect(verdict(evalRuns(runs)).state).toBe("failure");
  });

  it("a cancelled run superseded by a newer run of the same workflow is ignored", () => {
    const runs: CheckRun[] = [
      { id: 1, suite: 1, name: "configure", status: "completed", conclusion: "success" },
      { id: 2, suite: 1, name: "leg", status: "completed", conclusion: "cancelled" },
      { id: 3, suite: 5, name: "configure", status: "completed", conclusion: "success" },
      { id: 4, suite: 5, name: "leg", status: "completed", conclusion: "success" },
      { id: 5, suite: 9, name: "lint", status: "completed", conclusion: "success" },
    ];
    expect(liveRuns(runs).map((r: CheckRun) => r.id)).toEqual([1, 3, 4, 5]);
    expect(verdict(evalRuns(runs)).state).toBe("success");
  });

  it("only the superseded workflow's corpse is dropped when two workflows both have one", () => {
    // Workflow A (suites 1 -> 5) was re-run; workflow B (suite 3) was cancelled
    // and never re-run.  The global rule dropped both and reported success.
    const runs: CheckRun[] = [
      { id: 1, suite: 1, name: "a-build", status: "completed", conclusion: "cancelled" },
      { id: 2, suite: 3, name: "b-e2e", status: "completed", conclusion: "cancelled" },
      { id: 3, suite: 5, name: "a-build", status: "completed", conclusion: "success" },
    ];
    expect(evalRuns(runs).failed).toEqual(["b-e2e"]);
    expect(verdict(evalRuns(runs)).state).toBe("failure");
  });

  it("a suiteless snapshot is untouched — every pre-existing case is byte-identical", () => {
    // Only the tests hand-build runs without a suite; the API always sends one.
    const runs: CheckRun[] = [
      { id: 1, name: "build", status: "completed", conclusion: "cancelled" },
      { id: 2, name: "test", status: "completed", conclusion: "success" },
    ];
    expect(liveRuns(runs)).toEqual(runs);
  });

  it("is empty-safe (Math.max of nothing is -Infinity, not a verdict)", () => {
    expect(liveRuns([])).toEqual([]);
  });

  it("the FETCH carries the suite through — otherwise liveRuns is a no-op in prod", () => {
    // The hole this closes: every test above hand-builds runs WITH a `suite`,
    // so dropping `check_suite.id` from `fetchCheckRuns`' projection would keep
    // all of them green while the real gate went on condemning corpses.  Drive
    // the production mapping against an API-shaped payload instead.
    const apiPayload = {
      total_count: 1,
      check_runs: [
        {
          id: 7,
          name: "corpus-build-passed",
          status: "completed",
          conclusion: "cancelled",
          check_suite: { id: 42 },
        },
      ],
    };
    const fetchImpl = async () =>
      ({ ok: true, status: 200, json: async () => apiPayload }) as unknown as Response;
    return fetchCheckRuns("o/r", "sha", "t", { fetchImpl }).then((runs: unknown[]) => {
      expect(runs).toEqual([
        {
          id: 7,
          name: "corpus-build-passed",
          status: "completed",
          conclusion: "cancelled",
          suite: 42,
        },
      ]);
    });
  });
});

describe("verdict — snapshot to published state", () => {
  it("any failure wins, even while others are still pending (fail-fast)", () => {
    const v = verdict(evalRuns([run("fast-suite", "completed", "failure"), run("slow", "queued")]));
    expect(v.state).toBe("failure");
    expect(v.summary).toContain("fast-suite");
  });

  it("pending is BLOCKING but not failed — never green while checks run", () => {
    const v = verdict(evalRuns([green("done"), run("still-going", "in_progress")]));
    expect(v.state).toBe("pending");
    expect(v.summary).toContain("still-going");
  });

  it("zero other checks reporting blocks (fail-closed), it does not pass", () => {
    expect(verdict(evalRuns([])).state).toBe("pending");
  });

  it("a conflicted PR with nothing reporting fails and says why, instead of waiting forever", () => {
    // GitHub runs no pull_request workflow on a PR whose merge ref cannot be
    // built, so "waiting" on such a head never ends.
    expect(verdict(evalRuns([]), { conflicted: true })).toEqual({
      state: "failure",
      summary: CONFLICT_SUMMARY,
    });
    expect(CONFLICT_SUMMARY).toContain(
      "PR conflicts with main; workflows won't run until it's resolved",
    );
    // Not conflicted (or not known to be): the ordinary wait.
    expect(verdict(evalRuns([]), { conflicted: false }).state).toBe("pending");
    // Checks that did report decide the verdict as usual.
    expect(verdict(evalRuns([green("a")]), { conflicted: true }).state).toBe("success");
  });

  it("the sweep asks GitHub whether a silent open PR conflicts (wiring no unit test boots)", () => {
    const src = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../../scripts/pr-gate.mjs"),
      "utf8",
    );
    expect(src).toMatch(/mergeable_state === "dirty"/);
    expect(src).toMatch(/verdict\(snapshot, \{ conflicted \}\)/);
  });

  it("all triggered checks green → success", () => {
    const v = verdict(evalRuns([green("a"), green("b")]));
    expect(v.state).toBe("success");
    expect(v.summary).toContain("2");
  });
});

// ---------------------------------------------------------------------------
// The workflow_run trigger list — pinned against the real inventory.
// ---------------------------------------------------------------------------

/** The `name:` of a workflow file (first line by repo convention). */
function workflowName(file: string): string {
  const m = readFileSync(path.join(workflowsDir, file), "utf8").match(/^name:\s*(.+)$/m);
  expect(m, `${file} has no name:`).toBeTruthy();
  return (m as RegExpMatchArray)[1].trim().replace(/^['"]|['"]$/g, "");
}

/** The quoted entries of pr-gate.yml's `workflow_run.workflows:` list.
 *  Anchored on the indented KEY line, not the word — the file's comments and
 *  the `branches-ignore` block also contain "workflows"/list entries. */
function triggerList(): string[] {
  const src = readFileSync(path.join(workflowsDir, "pr-gate.yml"), "utf8");
  const start = src.search(/^ {4}workflows:\s*$/m);
  expect(start, "pr-gate.yml lost its workflow_run.workflows key").toBeGreaterThan(-1);
  const block = src.slice(start, src.indexOf("permissions:"));
  return [...block.matchAll(/-\s*'([^']+)'/g)].map((m) => nameOfPattern(m[1]!));
}

// ---------------------------------------------------------------------------
// The sweep's concurrency, pinned.
//
// The gate is event-driven, and the sweep is the safety net that un-parks a PR
// whose verdict stopped advancing.  (It is NOT a 15-minute cap: the cron is
// delivered at a ~3.5 h median, and the sweep also rides `workflow_run` — see
// the `schedule:` comment in pr-gate.yml.)  That net was itself broken by the
// concurrency block, in a
// way nothing tested: a `schedule` payload carries neither `pull_request` nor
// `workflow_run`, so the group key resolved to the literal `pr-gate-` and, with
// `cancel-in-progress: true`, each cron tick cancelled the previous one.  Under
// the runner starvation the sweep exists to survive, the sweep never ran.
//
// Both halves are pinned because both are load-bearing and the "obvious" fix to
// the first (a unique key per run) silently breaks correctness: unique keys let
// sweeps OVERLAP, and a slower sweep posting its older verdict last can re-park
// a PR it already greened.
//
// UPDATED 2026-09-08: `cancel-in-progress` is now FALSE on every path, and this
// file used to REQUIRE the opposite — it asserted the value was conditional and
// named `pull_request` / `workflow_run`, i.e. it pinned "cancel for the
// SHA-keyed events" as the safe shape.  Measurement falsified that.  A burst of
// completions did not collapse to the newest evaluation, it collapsed to none:
// of the last 100 `workflow_run`-triggered pr-gate runs, 94 `cancelled`, 4
// queued, 2 pending, ZERO successful.  An evaluation takes ~2m20s but waits far
// longer for a runner, so the next completing check cancelled it before it ever
// reached `publishCheck` — and with ~40 checks per SHA (times three SHAs during
// a merge-queue batch) the stream never ended.  Serialising instead caps the
// group at one running + one pending, which costs no extra runner (a PENDING
// run holds no slot; a CANCELLED one has already wasted the slot it claimed).
// The old assertion is kept below, inverted, so the reasoning is not silently
// re-derived in the direction that broke it.
// ---------------------------------------------------------------------------

/** The `concurrency:` block of pr-gate.yml, comments stripped. */
function concurrencyBlock(): { group: string; cancelInProgress: string } {
  const src = readFileSync(path.join(workflowsDir, "pr-gate.yml"), "utf8");
  const start = src.search(/^concurrency:\s*$/m);
  expect(start, "pr-gate.yml lost its top-level concurrency: key").toBeGreaterThan(-1);
  const block = src.slice(start, src.indexOf("\njobs:"));
  const group = block.match(/^\s*group:\s*(.+)$/m);
  const cancel = block.match(/^\s*cancel-in-progress:\s*(.+)$/m);
  expect(group, "concurrency block lost its group:").toBeTruthy();
  expect(cancel, "concurrency block lost its cancel-in-progress:").toBeTruthy();
  return {
    group: (group as RegExpMatchArray)[1].trim(),
    cancelInProgress: (cancel as RegExpMatchArray)[1].trim(),
  };
}

describe("pr-gate.yml concurrency does not cancel its own safety net", () => {
  it("the group key has a non-empty fallback for SHA-less events", () => {
    const { group } = concurrencyBlock();
    // Both SHA expressions are empty on `schedule` / `workflow_dispatch`.  With
    // no third alternative the key collapses to a single shared literal and
    // every sweep contends with every other sweep.
    expect(group).toContain("github.event.pull_request.head.sha");
    expect(group).toContain("github.event.workflow_run.head_sha");
    expect(
      /\|\|\s*'[^']+'\s*\}\}/.test(group),
      `group key needs a literal fallback for SHA-less (schedule / dispatch) events, got: ${group}`,
    ).toBe(true);
  });

  it("cancel-in-progress is a flat false — the RUNNING evaluation is never killed", () => {
    const { cancelInProgress } = concurrencyBlock();
    // A literal `false`, not an expression: every conditional spelling this
    // block has carried cancelled SOME path, and each one starved the verdict
    // on exactly the path it cancelled (the sweep first, then every SHA-keyed
    // event).  There is no path that benefits from killing an evaluation that
    // has already claimed its slot — it is the one about to publish.
    //
    // What this flag does NOT do, and this test used to be titled as though it
    // did: stop GitHub cancelling a superseded PENDING run.  That happens
    // regardless (measured 2026-09-10: 479 of 759 evaluations `cancelled`,
    // sampled ones with zero jobs), and it is harmless — a pending run holds
    // no runner, and the newest arrival, which is the tail evaluation, is
    // never the evicted one.
    expect(
      cancelInProgress,
      `cancel-in-progress must be a flat \`false\`, got: ${cancelInProgress}. ` +
        "Cancelling collapses a burst of check completions to no published " +
        "verdict at all (measured under `true`: 94 of 100 runs cancelled, 0 " +
        "successful), which parks the gate and gets green merge-queue entries " +
        "ejected. Under `false` a superseded PENDING run is still cancelled " +
        "(66 of 91 on 2026-09-10) — that is the design, because the newest " +
        "queued run always survives and publishes.",
    ).toBe("false");
  });

  it("the group key still serialises rather than letting runs overlap", () => {
    // With cancellation off, the group key is the ONLY thing preventing two
    // evaluations of one SHA from racing — a slower one posting its older
    // verdict last would re-park a PR it already greened. A unique-per-run key
    // (`github.run_id`, `github.run_attempt`) would reintroduce exactly that.
    const { group } = concurrencyBlock();
    expect(group).not.toContain("github.run_id");
    expect(group).not.toContain("github.run_attempt");
  });
});

describe("pr-gate.yml re-evaluates on every other workflow's completion", () => {
  const others = readdirSync(workflowsDir)
    .filter((f) => f.endsWith(".yml") && f !== "pr-gate.yml")
    .sort();
  const listed = new Set(triggerList());

  it("found the real inventory (the reader still works)", () => {
    expect(others.length).toBeGreaterThan(40);
    expect(listed.size).toBeGreaterThan(40);
  });

  for (const file of others) {
    it(`${file} is in the workflow_run list`, () => {
      const name = workflowName(file);
      expect(
        listed.has(name),
        `pr-gate.yml's workflow_run.workflows is missing '${name}' (${file}).\n` +
          "Without it, that workflow's completion never re-evaluates the gate " +
          "and a PR waiting only on it sticks at in_progress.",
      ).toBe(true);
    });
  }

  it("lists nothing that does not exist (stale names re-evaluate nothing)", () => {
    const real = new Set(others.map(workflowName));
    const stale = [...listed].filter((n) => !real.has(n));
    expect(stale, `stale workflow_run entries: ${stale.join("; ")}`).toEqual([]);
  });

  it("does not listen to itself", () => {
    expect(listed.has(workflowName("pr-gate.yml"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Park resilience — pinned.  A fully-green PR has been observed sitting at
// in_progress with nothing left to wait for.  Two 2026-09-10 measurements
// disagree on why (see the header of scripts/pr-gate.mjs): #2859 retired the
// branch-filtered "GitHub drops dispatches" counts as an artifact, and the C0
// unfiltered census counted 13 of 178 eligible completions producing no
// evaluation run at all.  The tail watch at the bottom of this file is the
// in-run answer either way; the two defenses pinned here are the older ones,
// each of which rots silently if removed:
//   1. `branches-ignore: [main]` on the workflow_run trigger — without it,
//      every push:main heavy-set completion (~60 per merge) creates an eval
//      run, a dispatch storm this gate has no reason to carry;
//   2. the sweep — a reconciler over open PRs for SHAs no watcher is still on.
//      It rides the same event stream it protects against, so it is a backstop
//      of last resort, not a cap on the outage.
// ---------------------------------------------------------------------------

/** The body of one job in pr-gate.yml, from its key to the next job (or EOF).
 *  Read by slicing rather than by parsing YAML because what these assertions
 *  are about is the literal `if:` expression GitHub evaluates — a YAML load
 *  would hand back the same string with its folding already applied, and the
 *  comments that explain each arm would be gone. */
function jobBlock(job: string): string {
  const src = readFileSync(path.join(workflowsDir, "pr-gate.yml"), "utf8");
  const start = src.search(new RegExp(`^ {2}${job}:\\s*$`, "m"));
  expect(start, `pr-gate.yml has no \`${job}:\` job`).toBeGreaterThan(-1);
  const rest = src.slice(start + 1);
  const next = rest.search(/^ {2}[a-z][\w-]*:\s*$/m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** A job's `if:` guard, with comment lines dropped so an arm mentioned only in
 *  prose can never satisfy an assertion about the expression. */
function jobGuard(job: string): string {
  const block = jobBlock(job);
  const start = block.indexOf("if:");
  expect(start, `the ${job} job lost its if: guard`).toBeGreaterThan(-1);
  const runsOn = block.indexOf("runs-on:", start);
  const concurrency = block.indexOf("concurrency:", start);
  const permissions = block.indexOf("permissions:", start);
  const end = Math.min(...[runsOn, concurrency, permissions].filter((i) => i > -1));
  return block
    .slice(start, end)
    .split("\n")
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");
}

const evalJobGuard = () => jobGuard("pr-gate-eval");

/** Evaluate the subset of the Actions expression language the `if:` guards
 *  here use: `'literal'`, dotted context paths (absent ⇒ null), `==`, `!=`,
 *  `!`, `&&`, `||` and parentheses.  Anything else throws, so a guard that
 *  grows a construct this does not know fails loudly instead of misreading. */
function evalGhExpr(src: string, ctx: Record<string, unknown>): boolean {
  const tokens = src.match(/'[^']*'|==|!=|&&|\|\||[!()]|[A-Za-z_][\w.-]*|\S/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const take = (t?: string) => {
    const tok = tokens[i++];
    if (t !== undefined && tok !== t) throw new Error(`expected ${t}, got ${tok} in ${src}`);
    return tok;
  };
  const truthy = (v: unknown) => v !== null && v !== undefined && v !== false && v !== "";
  const primary = (): unknown => {
    const tok = take();
    if (tok === "(") {
      const v = or();
      take(")");
      return v;
    }
    if (tok === "!") return !truthy(primary());
    if (tok?.startsWith("'")) return tok.slice(1, -1);
    if (tok && /^[A-Za-z_]/.test(tok)) {
      if (tok === "true" || tok === "false") return tok === "true";
      return tok
        .split(".")
        .reduce<unknown>((o, k) => (o as Record<string, unknown> | null)?.[k] ?? null, ctx);
    }
    throw new Error(`unsupported token ${tok} in ${src}`);
  };
  const cmp = (): unknown => {
    const l = primary();
    if (peek() === "==" || peek() === "!=") {
      const op = take();
      const r = primary();
      return op === "==" ? l === r : l !== r;
    }
    return l;
  };
  const and = (): unknown => {
    let v = cmp();
    while (peek() === "&&") {
      take();
      const r = cmp();
      v = truthy(v) && truthy(r);
    }
    return v;
  };
  const or = (): unknown => {
    let v = and();
    while (peek() === "||") {
      take();
      const r = and();
      v = truthy(v) || truthy(r);
    }
    return v;
  };
  const v = or();
  if (i !== tokens.length) throw new Error(`trailing ${tokens.slice(i).join(" ")} in ${src}`);
  return truthy(v);
}
const sweepJobGuard = () => jobGuard("sweep");

/** The sweep job's OWN concurrency block — the workflow-level one is keyed per
 *  SHA and so cannot serialise sweeps against each other. */
function sweepJobConcurrency(): { group: string; cancelInProgress: string } {
  const block = jobBlock("sweep");
  const start = block.indexOf("concurrency:");
  expect(start, "the sweep job lost its own concurrency: block").toBeGreaterThan(-1);
  const scoped = block.slice(start, block.indexOf("runs-on:", start));
  const group = scoped.match(/^\s*group:\s*(.+)$/m);
  const cancel = scoped.match(/^\s*cancel-in-progress:\s*(.+)$/m);
  expect(group, "the sweep's concurrency block lost its group:").toBeTruthy();
  expect(cancel, "the sweep's concurrency block lost its cancel-in-progress:").toBeTruthy();
  return {
    group: (group as RegExpMatchArray)[1].trim(),
    cancelInProgress: (cancel as RegExpMatchArray)[1].trim(),
  };
}

/** What the workflow-level `group:` resolves to on a `schedule` /
 *  `workflow_dispatch` payload, where all three SHA expressions are empty:
 *  the literal prefix plus the `|| '<fallback>'` alternative. */
function workflowGroupWithoutSha(): string {
  const { group } = concurrencyBlock();
  const prefix = group.slice(0, group.indexOf("${{"));
  const fallback = group.match(/\|\|\s*'([^']+)'\s*\}\}/);
  expect(fallback, `group key lost its SHA-less fallback literal: ${group}`).toBeTruthy();
  return `${prefix}${(fallback as RegExpMatchArray)[1]}`.trim();
}

describe("the sweep job can actually start on the cron", () => {
  // A job cannot acquire a concurrency group its own workflow run already
  // holds.  From #2835 until #2846 both names were `pr-gate-sweep` — the
  // workflow key resolves to it on exactly the SHA-less events the sweep runs
  // on — so every scheduled sweep failed in under a second with zero steps and
  // no logs, while the `workflow_run` sweeps (keyed `pr-gate-<head_sha>`, no
  // collision) all passed.  Nothing else in this file could see that: the
  // trigger, the throttle and the group were each individually correct.
  it("its group differs from the workflow group on the events it runs on", () => {
    const jobGroup = sweepJobConcurrency().group;
    expect(
      jobGroup,
      `the sweep job's concurrency group (${jobGroup}) is the string the ` +
        "workflow-level group resolves to on schedule / workflow_dispatch. " +
        "GitHub fails such a job at startup — 0 steps, no logs — so the " +
        "safety net silently stops running. Rename either one.",
    ).not.toBe(workflowGroupWithoutSha());
  });
});

describe("pr-gate survives a SHA whose evaluations stop arriving", () => {
  const src = readFileSync(path.join(workflowsDir, "pr-gate.yml"), "utf8");

  it("ignores main / merge-queue completions at the trigger (the storm source)", () => {
    const wrBlock = src.slice(src.indexOf("workflow_run:"), src.indexOf("permissions:"));
    expect(
      /branches-ignore:/.test(wrBlock) && /-\s*main\b/.test(wrBlock),
      "workflow_run must carry branches-ignore including main — every push:main " +
        "completion otherwise creates an eval run — a dispatch storm this gate\n" +
        "has no reason to carry",
    ).toBe(true);
  });

  it("carries the scheduled sweep (the idle-repo safety net)", () => {
    expect(/^\s*schedule:/m.test(src), "pr-gate.yml lost its schedule trigger").toBe(true);
    expect(/cron:/.test(src)).toBe(true);
  });

  // UPDATED 2026-09-09.  This block used to assert that `pr-gate-eval`'s guard
  // was the INVERTED form (`event_name != 'workflow_run' || …`), because that
  // was what let the SAME job fall through to sweep mode on schedule/dispatch.
  // The sweep is its own job now — it needs a throttle and a constant
  // concurrency group that the per-SHA evaluation must not have — so the
  // inversion is gone and pinning it would now block the fix that removed it.
  // What replaces it is the pair of properties that actually matter: the
  // evaluation runs on every path that HAS a SHA, and the sweep runs on the
  // paths that do not.
  it("the evaluation runs on every path that carries a SHA", () => {
    const guard = evalJobGuard();
    expect(guard).toContain("github.event_name == 'pull_request'");
    expect(guard).toContain("github.event_name == 'merge_group'");
    // A `workflow_run` completion is only worth evaluating when the run that
    // triggered it was itself a PR or merge-group run — those are the two
    // contexts whose head SHA this gate publishes on.
    expect(guard).toContain("github.event.workflow_run.event == 'pull_request'");
    expect(guard).toContain("github.event.workflow_run.event == 'merge_group'");
  });

  // The guard is EVALUATED, not grepped.  Every completion of a PR or
  // merge-group run starts an evaluation, whatever its conclusion — a skipped
  // run's check runs can still move the verdict (they retire a superseded
  // suite's cancelled corpse), so skipping it can skip the evaluation that
  // would have been last.  A `workflow_dispatch` evaluates only with a SHA
  // (the hand-off successor); without one it is the sweep's.
  it.each([
    ["pull_request", undefined, undefined, undefined, true],
    ["merge_group", undefined, undefined, undefined, true],
    ["workflow_run", "pull_request", "failure", undefined, true],
    ["workflow_run", "merge_group", "failure", undefined, true],
    ["workflow_run", "pull_request", "success", undefined, true],
    ["workflow_run", "pull_request", "cancelled", undefined, true],
    ["workflow_run", "merge_group", "timed_out", undefined, true],
    ["workflow_run", "pull_request", "action_required", undefined, true],
    ["workflow_run", "pull_request", "skipped", undefined, true],
    ["workflow_run", "merge_group", "skipped", undefined, true],
    ["workflow_run", "push", "failure", undefined, false],
    ["schedule", undefined, undefined, undefined, false],
    ["workflow_dispatch", undefined, undefined, "b1fec757", true],
    ["workflow_dispatch", undefined, undefined, "", false],
  ] as const)("on %s (run event %s, conclusion %s, head_sha input %s) evaluates: %s", (eventName, runEvent, conclusion, headSha, runs) => {
    const guard = evalJobGuard().replace(/^\s*if:\s*>-?/, "");
    const ctx = {
      github: {
        event_name: eventName,
        event: runEvent ? { workflow_run: { event: runEvent, conclusion } } : {},
      },
      inputs: headSha === undefined ? {} : { head_sha: headSha },
    };
    expect(evalGhExpr(guard, ctx), guard).toBe(runs);
  });

  it.each([
    ["schedule", undefined, true],
    ["workflow_dispatch", "", true],
    ["workflow_dispatch", "b1fec757", false],
    ["pull_request", undefined, false],
    ["merge_group", undefined, false],
  ] as const)("the sweep on %s (head_sha input %s) runs: %s", (eventName, headSha, runs) => {
    const guard = sweepJobGuard()
      .replace(/^\s*if:\s*>-?/, "")
      // The throttle arm calls functions the evaluator does not model; it is
      // pinned by its own case below and is false on every event listed here.
      .replace(/\|\|\s*\(github\.event_name == 'workflow_run'[\s\S]*$/, "");
    const ctx = {
      github: { event_name: eventName, event: {} },
      inputs: headSha === undefined ? {} : { head_sha: headSha },
    };
    expect(evalGhExpr(guard, ctx), guard).toBe(runs);
  });

  it("the sweep runs on ACTIVITY, not only on the cron that does not fire", () => {
    // The whole point of the 2026-09-09 change.  `schedule` alone is not a
    // safety net on this account: the cron asks for four sweeps an hour and
    // Actions delivers a mean gap of ~3.5 hours (re-measured 2026-09-10), so a
    // green PR (#2819) sat parked with all 241 of its checks green.  Riding
    // `workflow_run` is what closes it.
    const guard = sweepJobGuard();
    expect(
      guard.includes("github.event_name == 'workflow_run'"),
      `the sweep must ride workflow_run or it is back on the cron alone, got: ${guard}`,
    ).toBe(true);
    expect(guard).toContain("github.event_name == 'schedule'");
    expect(guard).toContain("github.event_name == 'workflow_dispatch'");
  });

  it("the sweep is throttled, and by something that costs no API call", () => {
    // Unthrottled it would ride EVERY completion — tens per SHA — and a sweep
    // costs a paged check-run fetch per open PR, which would exhaust the
    // per-repository GITHUB_TOKEN budget.  GitHub expressions have no
    // arithmetic, so the throttle is a last-digit string test on run_number
    // rather than a modulo.
    const guard = sweepJobGuard();
    expect(
      /endsWith\(\s*format\('\{0\}',\s*github\.run_number\s*\)/.test(guard),
      `the sweep's workflow_run arm must be throttled, got: ${guard}`,
    ).toBe(true);
  });

  it("the sweep serialises against ITSELF, not against one SHA", () => {
    // The workflow-level group is keyed per SHA, so it would happily run one
    // sweep per active SHA at once.  A constant job-level group is what caps
    // them at one running plus one pending.
    const block = sweepJobConcurrency();
    expect(
      /\$\{\{|github\./.test(block.group),
      `the sweep's concurrency group must be a CONSTANT, got: ${block.group}`,
    ).toBe(false);
    expect(block.cancelInProgress).toBe("false");
  });

  it("the sweep never posts a check run onto a SHA this gate evaluates", () => {
    // It is skipped on `pull_request` / `merge_group`, and a skipped job still
    // surfaces as a check run — so its name has to be excluded from the
    // verdict, or the gate counts its own plumbing.
    expect(sweepJobGuard()).not.toContain("github.event_name == 'pull_request'");
    expect(SELF_NAMES.has("pr-gate-sweep")).toBe(true);
  });

  it("sweep may list open PRs", () => {
    expect(/pull-requests:\s*read/.test(src)).toBe(true);
  });
});

describe("sweep reconciliation — currentGateState / sweepShouldPost", () => {
  it("reads the published gate state out of a snapshot", () => {
    expect(currentGateState([green("a")])).toBe("absent");
    expect(currentGateState([run("pr-gate", "in_progress"), green("a")])).toBe("pending");
    expect(currentGateState([run("pr-gate", "completed", "success")])).toBe("success");
    expect(currentGateState([run("pr-gate", "completed", "failure")])).toBe("failure");
  });

  it("posts exactly when the fresh verdict disagrees — the parked-PR fix", () => {
    // The observed outage: gate published `pending`, every check green.
    expect(sweepShouldPost("pending", { state: "success" })).toBe(true);
    // And the churn guard: identical verdicts are not re-posted every cycle.
    expect(sweepShouldPost("success", { state: "success" })).toBe(false);
    expect(sweepShouldPost("pending", { state: "pending" })).toBe(false);
    expect(sweepShouldPost("success", { state: "failure" })).toBe(true);
    expect(sweepShouldPost("absent", { state: "pending" })).toBe(true);
  });
});

describe("apiFetch — github.com's transient 5xx is not a verdict", () => {
  // Observed 2026-08-17: the scheduled sweep died on `503 No server is
  // currently available to service your request` while posting PR 6 of 12 —
  // a red `pr-gate` run that said nothing about any PR, and left the six
  // unswept.  The gate is the recovery path for every other check, so an API
  // blip must cost a retry, not the job.
  const res = (status: number) =>
    ({ ok: status >= 200 && status < 300, status, text: async () => "" }) as Response;
  const noSleep = async () => {};

  it("classifies what is worth retrying — transient yes, defect no", () => {
    for (const s of [429, 500, 502, 503, 504]) expect(isRetryableStatus(s), `${s}`).toBe(true);
    // A 401/403 is a bad token or a missing permission and a 422 is a malformed
    // body; retrying those only delays the honest failure.
    for (const s of [400, 401, 403, 404, 409, 422])
      expect(isRetryableStatus(s), `${s}`).toBe(false);
  });

  it("backs off 1s, 2s, 4s — bounded, so an evaluation stays seconds long", () => {
    expect([1, 2, 3].map(retryDelayMs)).toEqual([1000, 2000, 4000]);
    // v2's whole claim is that a gate run never parks a runner slot.
    let total = 0;
    for (let a = 1; a < API_MAX_ATTEMPTS; a += 1) total += retryDelayMs(a);
    expect(total).toBeLessThanOrEqual(10_000);
  });

  it("retries the 503 and returns the response that follows it", async () => {
    const seen: number[] = [];
    const statuses = [503, 503, 201];
    const fetchImpl = async () => {
      const s = statuses[seen.length];
      seen.push(s);
      return res(s);
    };
    const out = await apiFetch("u", {}, { fetchImpl, sleep: noSleep, onRetry: () => {} });
    expect(out.status).toBe(201);
    expect(seen).toEqual([503, 503, 201]);
  });

  it("does not retry a 422 — one call, and the caller still throws", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return res(422);
    };
    const out = await apiFetch("u", {}, { fetchImpl, sleep: noSleep, onRetry: () => {} });
    expect(calls).toBe(1);
    expect(out.ok).toBe(false);
  });

  it("gives up after the ladder and hands the failing response back to the caller", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return res(503);
    };
    const out = await apiFetch("u", {}, { fetchImpl, sleep: noSleep, onRetry: () => {} });
    // Still a Response, not a swallowed error: the call site's own
    // `if (!res.ok) throw` keeps producing its message unchanged.
    expect(calls).toBe(API_MAX_ATTEMPTS);
    expect(out.status).toBe(503);
  });

  it("retries a rejected fetch (reset socket / DNS) and rethrows on the last", async () => {
    let calls = 0;
    const flaky = async () => {
      calls += 1;
      if (calls < 3) throw new Error("ECONNRESET");
      return res(200);
    };
    expect(
      (await apiFetch("u", {}, { fetchImpl: flaky, sleep: noSleep, onRetry: () => {} })).ok,
    ).toBe(true);

    let always = 0;
    const dead = async () => {
      always += 1;
      throw new Error("ENOTFOUND");
    };
    await expect(
      apiFetch("u", {}, { fetchImpl: dead, sleep: noSleep, onRetry: () => {} }),
    ).rejects.toThrow("ENOTFOUND");
    expect(always).toBe(API_MAX_ATTEMPTS);
  });

  it("every GitHub call goes through it — a bare fetch would keep the old red", () => {
    // The helper is worthless if a call site skips it, and the miss is
    // invisible (the code reads fine and only fails during an outage).
    const src = readFileSync(path.join(repoRoot, "scripts/pr-gate.mjs"), "utf8");
    const bare = src.match(/await fetch\(/g) ?? [];
    expect(bare, "a call site still calls fetch directly instead of apiFetch").toEqual([]);
    // Six GitHub endpoints: list check runs, list open PRs, list the
    // merge-queue refs, read one PR's mergeable state, publish the check,
    // dispatch a hand-off successor.  (Counted excluding `apiFetch`'s own
    // definition.)
    expect((src.match(/(?<!function )\bapiFetch\(/g) ?? []).length).toBe(7);
  });
});

describe("publishCheck — one `pr-gate` run per SHA, updated in place", () => {
  // The merge refusal on #2593: every component check green, and
  //   405 Repository rule violations found
  //   Required status check "pr-gate" is expected.
  // The SHA carried THREE `pr-gate` runs — two stuck at "waiting on N/M"
  // because v2 created a new run per evaluation and never completed the old
  // ones, and one "all 8 triggered check(s) passed".  The draft→ready flip had
  // split them across two check suites, and the required-check evaluation read
  // a stale pending one.  Only a force-push to a fresh SHA cleared it.
  const ok = { ok: true, status: 200, text: async () => "" } as Response;
  const noSleep = async () => {};
  const V = { state: "success" as const, summary: "all 8 triggered check(s) passed" };

  const spy = (responses: Response[] = [ok]) => {
    const calls: { method: string; url: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = async (url: string, init: RequestInit) => {
      calls.push({
        method: init.method as string,
        url,
        body: JSON.parse(init.body as string),
      });
      return responses[calls.length - 1] ?? ok;
    };
    return { calls, opts: { fetchImpl, sleep: noSleep, onRetry: () => {} } };
  };

  it("finds the run to reuse — newest per name, null when the gate never published", () => {
    expect(
      existingGateRunId([
        { id: 1, name: "pr-gate", status: "in_progress", conclusion: null },
        { id: 2, name: "pr-gate", status: "completed", conclusion: "success" },
        { id: 3, name: "tests passed", status: "completed", conclusion: "success" },
      ]),
    ).toBe(2);
    expect(existingGateRunId([green("tests passed")])).toBe(null);
  });

  it("UPDATES the existing run instead of leaving a stale pending sibling", async () => {
    const { calls, opts } = spy();
    await publishCheck("o/r", "deadbeef", "t", V, 4242, opts);
    expect(calls.length).toBe(1);
    expect(calls[0].method).toBe("PATCH");
    expect(calls[0].url).toContain("/check-runs/4242");
    // head_sha is create-only — PATCH 422s on it.
    expect(calls[0].body.head_sha).toBeUndefined();
    expect(calls[0].body.status).toBe("completed");
    expect(calls[0].body.conclusion).toBe("success");
  });

  it("creates one the first time the gate publishes on a SHA", async () => {
    const { calls, opts } = spy();
    await publishCheck("o/r", "deadbeef", "t", V, null, opts);
    expect(calls.length).toBe(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toMatch(/\/check-runs$/);
    expect(calls[0].body.head_sha).toBe("deadbeef");
    expect(calls[0].body.name).toBe("pr-gate");
  });

  it("a pending verdict updates the SAME run — that is the whole fix", async () => {
    // Under v2 this call is what minted the run that later blocked the merge.
    const { calls, opts } = spy();
    await publishCheck(
      "o/r",
      "deadbeef",
      "t",
      { state: "pending", summary: "waiting on 2/8: tests passed, schema-load" },
      4242,
      opts,
    );
    expect(calls.map((c) => c.method)).toEqual(["PATCH"]);
    expect(calls[0].body.status).toBe("in_progress");
    expect(calls[0].body.conclusion).toBeUndefined();
  });

  it("falls back to creating when the run belongs to another app (403)", async () => {
    // Only the app that created a check run may update it.  Better a duplicate
    // than no verdict at all — and the log line says which happened.
    const forbidden = { ok: false, status: 403, text: async () => "" } as Response;
    const { calls, opts } = spy([forbidden, ok]);
    await publishCheck("o/r", "deadbeef", "t", V, 4242, { ...opts, onRetry: () => {} });
    expect(calls.map((c) => c.method)).toEqual(["PATCH", "POST"]);
    expect(calls[1].body.head_sha).toBe("deadbeef");
  });

  it("BOTH call sites pass the id — a `null` there silently restores the bug", () => {
    // publishCheck is correct in isolation and useless if a caller hands it
    // `null`: the SHA grows a second run and the merge refusal comes back.
    // Two call sites: `evaluateOnce` (which every single-SHA evaluation and
    // every tail-watch poll goes through) and the sweep — the sweep is what
    // finally published the green verdict on #2593 after the event-driven
    // path stopped moving it.
    const src = readFileSync(path.join(repoRoot, "scripts/pr-gate.mjs"), "utf8");
    const wired = src.match(/publishCheck\([^)]*existingGateRunId\(runs\)/g) ?? [];
    expect(wired.length, "a publishCheck call site is not passing existingGateRunId(runs)").toBe(2);
  });

  it("still throws the caller's message when publishing genuinely fails", async () => {
    const bad = { ok: false, status: 422, text: async () => "Invalid request" } as Response;
    const { opts } = spy([bad, bad]);
    await expect(publishCheck("o/r", "deadbeef", "t", V, 4242, opts)).rejects.toThrow(
      "GitHub API 422 posting check run",
    );
  });
});

// GitHub creates a job's check run once its `needs` have finished.  In the seconds
// between, a workflow shows nothing pending although its real jobs have yet to run.
describe("readSnapshot — green check runs are not yet a green SHA", () => {
  interface OpenRun {
    name: string;
    status: string;
    path: string;
  }
  const wf = (name: string, status: string, file = "tenancy-e2e.yml"): OpenRun => ({
    name,
    status,
    path: `.github/workflows/${file}`,
  });
  const json = (body: unknown) =>
    ({
      ok: true,
      status: 200,
      text: async () => "",
      json: async () => body,
    }) as unknown as Response;

  /** Serves one check-run list and one page of workflow runs per read, in order. */
  const github = (checks: CheckRun[][], openRuns: (OpenRun[] | Error)[]) => {
    const asked: string[] = [];
    const next = <T>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]!);
    const fetchImpl = async (url: string) => {
      if (url.includes("/actions/runs?")) {
        asked.push("runs");
        const page = next(openRuns);
        if (page instanceof Error)
          return { ok: false, status: 403, text: async () => page.message } as Response;
        return json({ workflow_runs: page });
      }
      asked.push("checks");
      const list = next(checks);
      return json({
        total_count: list.length,
        check_runs: list.map((r, i) => ({ ...r, id: i + 1, check_suite: { id: 7 } })),
      });
    };
    return { asked, opts: { fetchImpl, sleep: async () => {}, onRetry: () => {} } };
  };
  const read = async (g: ReturnType<typeof github>) => {
    const { snapshot } = await readSnapshot("o/r", "sha", "t", g.opts);
    return { snapshot, ...verdict(snapshot) };
  };
  const DONE = [green("tests passed"), green("same-tree (test) / decide"), green("cells")];

  it("every check run completed and one workflow run in progress is pending", async () => {
    for (const status of ["in_progress", "queued", "requested", "waiting", "pending"]) {
      const got = await read(github([DONE], [[wf("Tenancy", status), wf("Tests", "completed")]]));
      expect(got.state, status).toBe("pending");
      expect(got.summary).toContain("Tenancy (run still open)");
      // The watch takes over from here, so the SHA does not park.
      expect(shouldWatchTail(got.snapshot)).toBe(true);
    }
  });

  it("is green when every other run has finished, this gate's own aside", async () => {
    const own = wf("PR gate", "in_progress", "pr-gate.yml");
    const queued = { ...own, path: `${own.path}@refs/heads/main` };
    const got = await read(github([DONE], [[own, queued, wf("Tenancy", "completed")]]));
    expect(got.state).toBe("success");
  });

  it("reads the check runs again after the runs: a job that appeared and failed counts", async () => {
    const late = [...DONE, run("tenancy-e2e (node)", "completed", "failure")];
    const g = github([DONE, late], [[wf("Tenancy", "completed")]]);
    expect((await read(g)).state).toBe("failure");
    expect(g.asked).toEqual(["checks", "runs", "checks"]);
  });

  it("finds an open run behind a full first page", async () => {
    const page = Array.from({ length: 100 }, (_, i) => wf(`Leg ${i}`, "completed"));
    expect((await read(github([DONE], [page, [wf("Tenancy", "queued")]]))).state).toBe("pending");
  });

  it("publishes nothing when the runs cannot be read", async () => {
    await expect(read(github([DONE], [new Error("no access")]))).rejects.toThrow(
      "listing workflow runs",
    );
  });

  it("asks only when the answer would be success", async () => {
    const waiting = github([[...DONE, run("lint", "in_progress")]], [[]]);
    expect((await read(waiting)).state).toBe("pending");
    const red = github([[...DONE, run("lint", "completed", "failure")]], [[]]);
    expect((await read(red)).state).toBe("failure");
    expect([...waiting.asked, ...red.asked]).toEqual(["checks", "checks"]);
  });

  it("every verdict that is posted comes from it", () => {
    const src = readFileSync(path.join(repoRoot, "scripts/pr-gate.mjs"), "utf8");
    const body = src.slice(src.indexOf("export async function readSnapshot"));
    const inside = body.slice(0, body.indexOf("\n}\n"));
    const calls = (text: string) => text.match(/(?<!function )\bevaluate\(/g)?.length ?? 0;
    expect(calls(inside)).toBe(2);
    expect(calls(src), "a caller classifies check runs without reading the runs").toBe(2);
    expect(src.match(/await readSnapshot\(/g)?.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// THE TAIL WATCH — the park, measured, and the fix that closes it.
//
// MEASUREMENT (2026-09-10, repo-wide run listings with NO branch filter — the
// branch-filtered call every earlier diagnosis rested on structurally cannot
// see a `workflow_run`-triggered run, because GitHub attributes it to the
// DEFAULT branch: F65):
//
//   * 178 completions of listed workflows on non-`main` branches in the six
//     hours to 16:00Z produced 172 `PR gate` runs; 13 of those completions
//     produced NO RUN AT ALL.  ~7% of dispatches are simply not delivered.
//   * A drop on a SHA's LAST completion parks the gate.  #2819: the last
//     check (`behavioral-java`) completed at 05:49:10Z, the last evaluation
//     was created at 05:48:26Z, and the repo-wide run list is EMPTY from then
//     until 06:35:29Z — 47 minutes, one eligible completion, zero evaluations.
//     Ten of 22 measurable merged PRs parked >= 5 min fully green.
//   * The two standing theories do not survive.  Cancellation: 479 of 759
//     evaluations are still `cancelled` AFTER #2822 set
//     `cancel-in-progress: false` (GitHub evicts a superseded PENDING run
//     regardless), yet a sample of them had ZERO jobs — they cost no runner,
//     and the NEWEST arrival, which is the tail one, is never the evicted one.
//     A read-after-write race: an evaluation dispatched BY a completion reads
//     the API strictly after it.
//
// Each arm below is a seeded-defect proof for one clause of the fix, and the
// CONTROL arm is the mutation proof: replay the same measured timeline with
// the watch removed and the gate never publishes anything but `in_progress`.
// ---------------------------------------------------------------------------

describe("shouldWatchTail — when an evaluation stops trusting the next dispatch", () => {
  const snap = (total: number, pending: number, failed = 0) => ({
    total,
    pending: Array.from({ length: pending }, (_, i) => `p${i}`),
    failed: Array.from({ length: failed }, (_, i) => `f${i}`),
  });

  it("arms on the measured park shapes — median 1 outstanding, max 7", () => {
    // #2819 / #2674 / #2847 / #2832 / #2742 / #2747 / #2756 (1 outstanding),
    // #2721 (2), #2846 (6), #2845 (7).  All ten must arm, or the fix does not
    // reach the PRs it was measured on.
    for (const outstanding of [1, 2, 6, 7]) {
      expect(shouldWatchTail(snap(239, outstanding)), `${outstanding} outstanding`).toBe(true);
    }
  });

  it("does not arm on a terminal snapshot — nothing to watch out", () => {
    expect(shouldWatchTail(snap(10, 0))).toBe(false);
    // A failure is final for this SHA: re-running the red check produces its
    // own completion and its own evaluation.  Watching it would hold a runner
    // to re-publish a verdict that cannot change.
    expect(shouldWatchTail(snap(10, 2, 1))).toBe(false);
  });

  it("CONTROL — does not arm at PR-open time, which would be v1 all over again", () => {
    // The `pull_request`-event evaluation fires when every check is queued and
    // none has reported.  Without the `pending < total` conjunct this snapshot
    // arms the watch and parks a runner slot for the PR's whole CI cycle —
    // exactly the failure that killed v1 (six parked gates ~ a third of the
    // ~20-slot pool, starving the jobs they waited for).
    expect(shouldWatchTail(snap(5, 5))).toBe(false);
    expect(shouldWatchTail({ total: 0, pending: [], failed: [] })).toBe(false);
  });

  it("does not arm beyond the near-green bound — the cost brake is real", () => {
    expect(shouldWatchTail(snap(239, TAIL_PENDING_MAX))).toBe(true);
    expect(shouldWatchTail(snap(239, TAIL_PENDING_MAX + 1))).toBe(false);
  });
});

describe("watchTail — replaying #2819's dropped tail dispatch", () => {
  interface Snap {
    name: string;
    status: string;
    conclusion: string | null;
  }
  const done = (name: string): Snap => ({ name, status: "completed", conclusion: "success" });
  const running = (name: string): Snap => ({ name, status: "in_progress", conclusion: null });

  /** A GitHub double: serves a scripted sequence of check-run snapshots to the
   *  GETs and records every check-run body the gate PUBLISHES.  Both halves
   *  matter — a fix that reads correctly and never publishes is the bug. */
  const gh = (snapshots: Snap[][]) => {
    const published: { status: string; conclusion?: string; summary: string }[] = [];
    let reads = 0;
    const fetchImpl = async (url: string, init: RequestInit = {}) => {
      if (url.includes("/actions/runs?")) return noOpenRuns();
      if (url.includes("/check-runs?")) {
        const runs = snapshots[Math.min(reads, snapshots.length - 1)];
        reads += 1;
        return {
          ok: true,
          status: 200,
          text: async () => "",
          json: async () => ({
            total_count: runs.length,
            check_runs: runs.map((r, i) => ({ ...r, id: i + 1, check_suite: { id: 7 } })),
          }),
        } as unknown as Response;
      }
      const body = JSON.parse(init.body as string);
      published.push({
        status: body.status,
        conclusion: body.conclusion,
        summary: body.output.summary,
      });
      return { ok: true, status: 200, text: async () => "" } as unknown as Response;
    };
    return { fetchImpl, published, readCount: () => reads };
  };

  /** A fake clock the injected `sleep` advances, so a 15-minute budget costs
   *  no wall time and the poll count is exact rather than approximate. */
  const clock = () => {
    let t = 0;
    return {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
    };
  };

  // The measured timeline: 05:48:26Z evaluation, `behavioral-java` still
  // running; 05:49:10Z it completes; NO dispatch follows for 47 minutes.
  const TAIL_PENDING = [
    done("tests passed"),
    done("corpus-build-passed"),
    running("behavioral-java"),
  ];
  const ALL_GREEN = [done("tests passed"), done("corpus-build-passed"), done("behavioral-java")];

  it("CONTROL — without the watch, the only verdict ever published is in_progress", async () => {
    // The mutation proof.  This is byte-for-byte what the gate did before the
    // fix: one read, one publish, exit.  The completion at 05:49:10Z arrives
    // afterwards, its dispatch is dropped, and nothing re-reads the SHA — so
    // `pr-gate` sits at `in_progress` and branch protection reports
    // "Required status check `pr-gate` is expected".
    const { fetchImpl, published } = gh([TAIL_PENDING, ALL_GREEN]);
    const { snapshot } = await evaluateOnce("o/r", "13871fcc", "t", {
      fetchImpl,
      sleep: async () => {},
      onRetry: () => {},
    });
    expect(published.map((p) => p.status)).toEqual(["in_progress"]);
    expect(published.some((p) => p.conclusion === "success")).toBe(false);
    // …and the snapshot that produced it is exactly the one the fix arms on,
    // so the control and the fix are proved against the SAME timeline.
    expect(shouldWatchTail(snapshot)).toBe(true);
  });

  it("with the watch, the same timeline reaches success with no further dispatch", async () => {
    const { fetchImpl, published } = gh([TAIL_PENDING, ALL_GREEN]);
    const { now, sleep } = clock();
    const opts = { fetchImpl, sleep, now, onRetry: () => {}, log: () => {} };
    const { snapshot, verdict: v } = await evaluateOnce("o/r", "13871fcc", "t", opts);
    expect(shouldWatchTail(snapshot)).toBe(true);
    const final = await watchTail("o/r", "13871fcc", "t", v, opts);
    expect(final.state).toBe("success");
    expect(published.map((p) => p.status)).toEqual(["in_progress", "completed"]);
    expect(published.at(-1)?.conclusion).toBe("success");
  });

  it("stops at the FIRST terminal verdict rather than burning the budget", async () => {
    const { fetchImpl, published } = gh([ALL_GREEN]);
    const { now, sleep } = clock();
    const t0 = now();
    await watchTail(
      "o/r",
      "sha",
      "t",
      { state: "pending", summary: "waiting" },
      { fetchImpl, sleep, now, onRetry: () => {}, log: () => {} },
    );
    // One poll, not thirty: the watch is a tail, not a poller.
    expect(now() - t0).toBe(TAIL_POLL_MS);
    expect(published.length).toBe(1);
  });

  it("a red tail publishes the failure and exits — it does not wait it out", async () => {
    const RED: Snap[] = [
      done("tests passed"),
      { name: "behavioral-java", status: "completed", conclusion: "failure" },
    ];
    const { fetchImpl, published } = gh([RED]);
    const { now, sleep } = clock();
    const final = await watchTail(
      "o/r",
      "sha",
      "t",
      { state: "pending", summary: "waiting" },
      { fetchImpl, sleep, now, onRetry: () => {}, log: () => {} },
    );
    expect(final.state).toBe("failure");
    expect(published.at(-1)?.conclusion).toBe("failure");
  });

  it("does not re-PATCH an unchanged verdict — many reads, one write", async () => {
    // A watch that re-published every 30s would churn the check run and burn
    // the per-repository token budget the sweep also draws on.
    const { fetchImpl, published, readCount } = gh([TAIL_PENDING]);
    const { now, sleep } = clock();
    await watchTail(
      "o/r",
      "sha",
      "t",
      { state: "pending", summary: "waiting on 1/3: behavioral-java" },
      { fetchImpl, sleep, now, onRetry: () => {}, log: () => {} },
    );
    expect(readCount()).toBe(TAIL_BUDGET_MS / TAIL_POLL_MS);
    // The first read's verdict differs from the hand-written `initial` above,
    // so exactly one publish happens; every identical one after it is skipped.
    expect(published.length).toBe(1);
  });

  it("gives up at the budget instead of holding a runner forever", async () => {
    const { fetchImpl } = gh([TAIL_PENDING]);
    const { now, sleep } = clock();
    const t0 = now();
    const final = await watchTail(
      "o/r",
      "sha",
      "t",
      { state: "pending", summary: "waiting" },
      { fetchImpl, sleep, now, onRetry: () => {}, log: () => {} },
    );
    expect(final.state).toBe("pending");
    expect(now() - t0).toBe(TAIL_BUDGET_MS);
  });
});

describe("the tail watch is actually wired in — a pure function nobody calls is not a fix", () => {
  const script = () => readFileSync(path.join(repoRoot, "scripts/pr-gate.mjs"), "utf8");

  it("the single-SHA path guards watchTail with shouldWatchTail", () => {
    // §90's lesson: verifying that a mechanism EXISTS is not verifying it
    // reaches the thing it names.  Every arm above would stay green with the
    // call site deleted.
    expect(script()).toMatch(/if \(!shouldWatchTail\(snapshot\)\) return/);
    expect(script()).toMatch(/await watchTail\(repo, sha, token, v, opts\)/);
    expect(script()).toMatch(/await evaluateSha\(repo, sha, token, generation, ref\)/);
  });

  it("the eval job's timeout leaves room for the whole budget", () => {
    // A 10-minute timeout against a 15-minute budget kills the watch mid-tail
    // and restores the park it exists to prevent.
    const block = jobBlock("pr-gate-eval");
    const m = block.match(/^\s*timeout-minutes:\s*(\d+)\s*$/m);
    expect(m, "the pr-gate-eval job lost its timeout-minutes").toBeTruthy();
    const minutes = Number((m as RegExpMatchArray)[1]);
    expect(
      minutes,
      `timeout-minutes: ${minutes} is not above the ${TAIL_BUDGET_MS / 60_000}-minute tail budget`,
    ).toBeGreaterThan(TAIL_BUDGET_MS / 60_000);
  });

  it("the knobs stay sized to the measurement", () => {
    // Outstanding checks at the last DELIVERED evaluation, over the ten
    // measured parks: median 1, max 7.  Minutes from that evaluation to the
    // last completion: median 1.2, 9 of 10 within 5, max 16.9.
    expect(TAIL_PENDING_MAX).toBeGreaterThanOrEqual(7);
    expect(TAIL_BUDGET_MS).toBeGreaterThanOrEqual(15 * 60_000);
    // …and bounded, because the watch holds a runner slot while it runs.
    expect(TAIL_PENDING_MAX).toBeLessThanOrEqual(12);
    expect(TAIL_BUDGET_MS).toBeLessThanOrEqual(20 * 60_000);
    expect(TAIL_POLL_MS).toBeLessThanOrEqual(60_000);
  });
});

// ---------------------------------------------------------------------------
// The hand-off, replayed on a merge-queue head (b1fec757,
// 2026-12-17), from the repo-wide `PR gate` run list and each evaluation's
// job log.  Minutes after the group formed at 06:50Z:
//
//   15.3  completion delivered → watcher (run 257994), 6 outstanding
//   17.0  completion delivered → run 257998, pending behind the watcher
//   30.8  257994's budget runs out; 257998 starts and watches
//   46.8  257998's budget runs out — `test (corpus censuses)` still running
//   54.0  `test (corpus censuses)` / `tests passed` complete; the dispatch for
//         that completion is NEVER created, and the head sits at in_progress
//         until a hand re-run at 81.2.
//
// The simulator serialises runs the way the per-SHA concurrency group does
// (one running, the newest pending survives) and drives the REAL
// `evaluateSha` / `watchTail` through a GitHub double on a virtual clock.  A
// `workflow_dispatch` POST from the gate is a run queued at the moment it is
// made — the only dispatch the double can deliver that the event stream did
// not.
// ---------------------------------------------------------------------------

describe("the hand-off — replaying the b1fec757 merge-group park", () => {
  const MIN = 60_000;
  interface Leg {
    name: string;
    doneAt: number;
    conclusion?: string;
  }
  const LEGS: Leg[] = [
    { name: "behavioral-passed", doneAt: 15.3 * MIN },
    { name: "migration-evolution-e2e-passed", doneAt: 16.4 * MIN },
    { name: "corpus-build-passed", doneAt: 17 * MIN },
    { name: "test (corpus censuses)", doneAt: 53.9 * MIN },
    { name: "tests passed", doneAt: 54 * MIN },
    { name: "check", doneAt: 1.8 * MIN },
  ];

  /** Run the timeline.  `delivered` are the completion dispatches GitHub
   *  actually created runs for; `evaluate` is the code under test for one run. */
  async function replay(
    legs: Leg[],
    delivered: number[],
    evaluate: (opts: Record<string, unknown>, generation: number) => Promise<unknown>,
    horizon = 90 * MIN,
  ) {
    let t = 0;
    const published: { at: number; status: string; conclusion?: string }[] = [];
    const queued: { at: number; generation: number }[] = delivered.map((at) => ({
      at,
      generation: 0,
    }));
    let dispatches = 0;
    const fetchImpl = async (url: string, init: RequestInit = {}) => {
      if (url.includes("/actions/runs?")) return noOpenRuns();
      if (url.includes("/check-runs?")) {
        const runs = legs.map((l, i) => ({
          id: i + 1,
          name: l.name,
          status: t >= l.doneAt ? "completed" : "in_progress",
          conclusion: t >= l.doneAt ? (l.conclusion ?? "success") : null,
          check_suite: { id: 1 },
        }));
        return {
          ok: true,
          status: 200,
          text: async () => "",
          json: async () => ({ total_count: runs.length, check_runs: runs }),
        } as unknown as Response;
      }
      const body = JSON.parse(init.body as string);
      if (url.endsWith("/dispatches")) {
        dispatches += 1;
        queued.push({ at: t, generation: Number(body.inputs.generation) });
        expect(body.inputs.head_sha).toBe("b1fec757");
        expect(body.ref).toBe("main");
        return { ok: true, status: 204, text: async () => "" } as unknown as Response;
      }
      published.push({ at: t, status: body.status, conclusion: body.conclusion });
      return { ok: true, status: 200, text: async () => "" } as unknown as Response;
    };
    const opts = {
      fetchImpl,
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      onRetry: () => {},
      log: () => {},
    };
    // One running, the newest pending survives: when the group frees, every
    // run queued by then collapses to the newest of them.
    while (t < horizon) {
      const ready = queued.filter((q) => q.at <= t);
      const next = ready.length > 0 ? ready.at(-1) : queued.sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      for (const q of ready.length > 0 ? ready : [next]) queued.splice(queued.indexOf(q), 1);
      t = Math.max(t, next.at);
      await evaluate(opts, next.generation);
    }
    return { published, dispatches };
  }

  const DELIVERED = [15.3 * MIN, 17 * MIN];
  const finalState = (published: { status: string; conclusion?: string }[]) => {
    const last = published.at(-1);
    return last?.status === "completed" ? last.conclusion : "in_progress";
  };

  it("CONTROL — the pre-fix path (watch, then exit) leaves the head at in_progress", async () => {
    // The mutation proof: the single-SHA path exactly as it ran on 2026-12-17.
    const { published, dispatches } = await replay(LEGS, DELIVERED, async (opts) => {
      const { snapshot, verdict: v } = await evaluateOnce("o/r", "b1fec757", "t", opts);
      if (shouldWatchTail(snapshot)) await watchTail("o/r", "b1fec757", "t", v, opts);
    });
    expect(dispatches).toBe(0);
    expect(finalState(published)).toBe("in_progress");
  });

  it("with the hand-off, the same timeline goes green within a poll of the last check", async () => {
    const { published, dispatches } = await replay(LEGS, DELIVERED, (opts, generation) =>
      evaluateSha("o/r", "b1fec757", "t", generation, "main", opts),
    );
    expect(finalState(published)).toBe("success");
    const green = published.find((p) => p.conclusion === "success");
    expect(green?.at).toBeGreaterThanOrEqual(54 * MIN);
    expect(green?.at).toBeLessThanOrEqual(54 * MIN + TAIL_POLL_MS);
    expect(dispatches).toBeGreaterThan(0);
    expect(dispatches).toBeLessThanOrEqual(HANDOFF_MAX);
  });

  it("stops handing off at the cap — a check that never finishes does not hold a runner forever", async () => {
    const stuck = LEGS.map((l) =>
      l.name === "test (corpus censuses)" ? { ...l, doneAt: Number.POSITIVE_INFINITY } : l,
    );
    const { published, dispatches } = await replay(
      stuck,
      DELIVERED,
      (opts, generation) => evaluateSha("o/r", "b1fec757", "t", generation, "main", opts),
      400 * MIN,
    );
    expect(dispatches).toBe(HANDOFF_MAX);
    expect(finalState(published)).toBe("in_progress");
  });

  it("a red tail never hands off — failure is terminal", async () => {
    const red = LEGS.map((l) =>
      l.name === "test (corpus censuses)" ? { ...l, conclusion: "failure" } : l,
    );
    const { published, dispatches } = await replay(red, DELIVERED, (opts, generation) =>
      evaluateSha("o/r", "b1fec757", "t", generation, "main", opts),
    );
    expect(finalState(published)).toBe("failure");
    expect(dispatches).toBeLessThanOrEqual(HANDOFF_MAX);
  });

  it("shouldHandOff: near-green and under the cap only", () => {
    const snap = (total: number, pending: number, failed = 0) => ({
      total,
      pending: Array.from({ length: pending }, (_, i) => `p${i}`),
      failed: Array.from({ length: failed }, (_, i) => `f${i}`),
    });
    expect(shouldHandOff(snap(46, 1), 0)).toBe(true);
    expect(shouldHandOff(snap(46, 1), HANDOFF_MAX - 1)).toBe(true);
    expect(shouldHandOff(snap(46, 1), HANDOFF_MAX)).toBe(false);
    expect(shouldHandOff(snap(46, 0), 0)).toBe(false);
    expect(shouldHandOff(snap(46, 1, 1), 0)).toBe(false);
    expect(shouldHandOff(snap(46, TAIL_PENDING_MAX + 1), 0)).toBe(false);
    expect(shouldHandOff(null, 0)).toBe(false);
  });

  it("dispatchSuccessor throws on a refused dispatch rather than exiting green", async () => {
    const fetchImpl = async () =>
      ({ ok: false, status: 403, text: async () => "forbidden" }) as unknown as Response;
    await expect(
      dispatchSuccessor("o/r", "sha", "t", 1, "main", {
        fetchImpl,
        sleep: async () => {},
        onRetry: () => {},
      }),
    ).rejects.toThrow(/403 dispatching the successor/);
  });
});

describe("the hand-off is wired into pr-gate.yml", () => {
  const src = readFileSync(path.join(workflowsDir, GATE_WORKFLOW), "utf8");

  it("the dispatched workflow is this gate, and it takes the SHA and generation inputs", () => {
    const dispatch = src.slice(src.indexOf("  workflow_dispatch:"), src.indexOf("  workflow_run:"));
    expect(dispatch).toMatch(/^ {6}head_sha:/m);
    expect(dispatch).toMatch(/^ {6}generation:/m);
  });

  it("the successor joins its SHA's concurrency group, so it waits for the watcher", () => {
    // Without `inputs.head_sha` in the key the successor lands in `no-sha`,
    // runs alongside the watcher, and two evaluations of one SHA race.
    expect(concurrencyBlock().group).toContain("inputs.head_sha");
  });

  it("the eval job may dispatch, and still may publish", () => {
    const block = jobBlock("pr-gate-eval");
    expect(block).toMatch(/^ {6}actions:\s*write\s*$/m);
    expect(block).toMatch(/^ {6}checks:\s*write\s*$/m);
    expect(block).toMatch(/HEAD_SHA:.*inputs\.head_sha/);
    expect(block).toMatch(/HANDOFF_GENERATION:/);
  });
});

describe("the reconcilers reach merge-group heads, and the watchdog posts only stuck ones", () => {
  it("reconcileTargets visits every open PR head and every live queue head, once each", () => {
    const targets = reconcileTargets(
      [
        { number: 7572, sha: "aaa" },
        { number: 7597, sha: "bbb" },
      ],
      [
        { label: "gh-readonly-queue/main/pr-7565-281deb4d", sha: "b1fec757" },
        { label: "gh-readonly-queue/main/pr-7597-b1fec757", sha: "bbb" },
      ],
    );
    expect(targets.map((t: { sha: string }) => t.sha)).toEqual(["aaa", "bbb", "b1fec757"]);
    expect(targets.find((t: { sha: string }) => t.sha === "b1fec757")?.pr).toBeNull();
  });

  it("watchdogShouldPost: a finished head under a parked gate, and nothing else", () => {
    // The b1fec757 park: every check green, gate in_progress.
    expect(watchdogShouldPost("pending", { state: "success" })).toBe(true);
    expect(watchdogShouldPost("absent", { state: "success" })).toBe(true);
    expect(watchdogShouldPost("pending", { state: "failure" })).toBe(true);
    expect(watchdogShouldPost("failure", { state: "success" })).toBe(true);
    // Checks still running belong to the event path and the tail watch.
    expect(watchdogShouldPost("pending", { state: "pending" })).toBe(false);
    expect(watchdogShouldPost("absent", { state: "pending" })).toBe(false);
    // Already right: no churn.
    expect(watchdogShouldPost("success", { state: "success" })).toBe(false);
  });

  it("the parked snapshot is one the watchdog posts on", () => {
    const runs = [
      { name: "tests passed", status: "completed", conclusion: "success" },
      { name: "test (corpus censuses)", status: "completed", conclusion: "success" },
      { name: "pr-gate", status: "in_progress", conclusion: null },
    ];
    const v = verdict(evaluate(runs, SELF_NAMES));
    expect(watchdogShouldPost(currentGateState(runs), v)).toBe(true);
  });

  it("the script reconciles queue heads and runs the watchdog mode the workflow selects", () => {
    const script = readFileSync(path.join(repoRoot, "scripts/pr-gate.mjs"), "utf8");
    expect(script).toMatch(/const targets = reconcileTargets\(prs, queue\)/);
    expect(script).toMatch(/matching-refs\/heads\/\$\{QUEUE_REF_PREFIX\}/);
    expect(script).toMatch(
      /PR_GATE_MODE === "watchdog"\) \{\s*await reconcile\(repo, token, watchdogShouldPost/,
    );
    expect(script).toMatch(/await reconcile\(repo, token, sweepShouldPost, "sweep"\)/);
  });

  it("pr-gate-watchdog.yml runs the watchdog mode on a cron with the rights it needs", () => {
    const wd = readFileSync(path.join(workflowsDir, "pr-gate-watchdog.yml"), "utf8");
    expect(wd).toMatch(/^ {2}schedule:/m);
    expect(wd).toMatch(/PR_GATE_MODE:\s*watchdog/);
    expect(wd).toMatch(/^ {2}checks:\s*write/m);
    expect(wd).toMatch(/^ {2}pull-requests:\s*read/m);
    expect(wd).toMatch(/run: node scripts\/pr-gate\.mjs/);
  });

  it("every job that evaluates may list workflow runs, which the gate reads before a success", () => {
    for (const file of ["pr-gate.yml", "pr-gate-watchdog.yml"]) {
      const yml = readFileSync(path.join(workflowsDir, file), "utf8");
      // The workflow's own block, and each job block that replaces it.
      const blocks = [...yml.matchAll(/^( *)permissions:\n((?:\1 {2}.*\n)+)/gm)].map((m) => m[2]);
      expect(blocks.length, file).toBe(file === "pr-gate.yml" ? 2 : 1);
      for (const block of blocks) expect(block, file).toMatch(/^ +actions: (?:read|write)$/m);
    }
  });
});
