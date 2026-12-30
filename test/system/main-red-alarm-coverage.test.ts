// main-red alarm coverage ratchet.
//
// WHY THIS EXISTS
// ---------------
// Branch protection requires only the fast `tests passed` rollup, so every
// heavy gate reports on `main` AFTER the merge. `ci-red-alarm.yml` is the
// signal that a post-merge gate went red — it opens (or comments on) one
// `ci-red` issue whenever a watched workflow concludes `failure` on main.
//
// Its watchlist used to be hand-curated, which reintroduced the exact hole it
// was built to close: `API call (typed in-system call runtime e2e)` failed on
// 100% of its main pushes for two days (Aug 2–4, 2026) and nothing said so,
// because nobody had added it to the list. A gate that is NEVER green has no
// red transition to notice — the alarm is the only thing that would have
// spoken, and it was not listening.
//
// So the rule is now mechanical, and this test is what enforces it:
//
//     every workflow that runs UNATTENDED on main is on the watchlist —
//     `push: main` gates AND `schedule:` ones.
//
// The SCHEDULE half was added on 2026-08-23, after the same hole reopened one
// tier up. `Schemathesis contract fuzzing` is nightly-only, so it was outside
// a rule that read `push: main`, and it ran red on three consecutive nights
// with nothing listening. The alarm's own recovery job had assumed otherwise
// the whole time ("a nightly schedule failure alarms the same as a push
// failure, so recovery has to clear it too") — so a nightly failure could hold
// the `ci-red` issue SHUT while never being able to open it.
//
// `workflow_run.workflows` takes glob patterns, and one entry per gate keeps the
// list readable, so it is spelled out in the YAML with special characters escaped;
// this test is what keeps that spelling honest. Adding a main gate without alarming
// on it now fails the fast suite, in the same audit→gate ratchet
// `merge-queue-readiness.test.ts` applies to the merge queue.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { UNWATCHED } from "../../scripts/ci-red-alarm.mjs";
import { nameOfPattern } from "../_helpers/workflow-name-pattern.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const workflowsDir = path.resolve(here, "../../.github/workflows");

const ALARM = "ci-red-alarm.yml";

/** Top-level `name:` of a workflow — the identity `workflow_run` matches on. */
function workflowName(source: string): string | undefined {
  const m = source.match(/^name:[ \t]*(.+)$/m);
  return m ? stripQuotes(m[1].trim()) : undefined;
}

function stripQuotes(s: string): string {
  return s.replace(/^['"]|['"]$/g, "");
}

/**
 * Does this workflow trigger on a push to `main`?
 *
 * Deliberately small reader over the block-style `on:` every workflow here
 * uses (same discipline as `merge-queue-readiness.test.ts` — no YAML parser is
 * resolvable in this repo's dependency tree). The "reads every workflow" case
 * below fails loudly if that stops holding.
 */
function pushesOnMain(source: string): boolean {
  const lines = source.split("\n").map((l) => l.replace(/\r$/, ""));
  let inOn = false;
  let inPush = false;
  for (const line of lines) {
    if (/^\s*#/.test(line)) continue;
    if (/^\S/.test(line)) {
      inOn = /^on:\s*$/.test(line);
      inPush = false;
      continue;
    }
    if (!inOn) continue;
    if (/^ {2}\S/.test(line)) inPush = /^ {2}push:/.test(line);
    if (!inPush) continue;
    // `branches: [main]` — the only form used here; the flow-seq check keeps a
    // `branches: [main-something]` from matching by substring.
    const m = line.match(/^ {4}branches:\s*\[(.+)\]\s*$/);
    if (m?.[1].split(",").some((b) => stripQuotes(b.trim()) === "main")) return true;
  }
  return false;
}

/**
 * Does this workflow run on a `schedule:` (cron)?
 *
 * Same deliberately-small block-style reader as `pushesOnMain`; a scheduled run
 * carries `head_branch: main` (schedules fire on the default branch), which is
 * what the alarm's `if` filters on, so a scheduled failure is a main failure.
 */
function runsOnSchedule(source: string): boolean {
  const lines = source.split("\n").map((l) => l.replace(/\r$/, ""));
  let inOn = false;
  for (const line of lines) {
    if (/^\s*#/.test(line)) continue;
    if (/^\S/.test(line)) {
      inOn = /^on:\s*$/.test(line);
      continue;
    }
    if (inOn && /^ {2}schedule:/.test(line)) return true;
  }
  return false;
}

/**
 * Scheduled workflows deliberately left OFF the watchlist, each with the reason
 * it is not a main-health signal.  An allowlist ratchets: an entry naming a
 * workflow that no longer exists fails below, so a stale exemption cannot
 * outlive the thing it exempts.
 */
const UNWATCHED_SCHEDULES: Record<string, string> = {
  // Its cron is a */15 sweep over OPEN PRS — a safety net for dropped
  // `workflow_run` dispatches, not a gate on main.  A broken sweep would post
  // 96 comments a day onto the single `ci-red` issue, which is how an alarm
  // stops being read.
  "pr-gate.yml": "the */15 cron sweeps open PRs, not main",
  // Housekeeping on a 10-minute cron: it cancels runs, it gates nothing, and a
  // broken sweep would post ~144 comments a day onto the single `ci-red` issue.
  "cancel-dead-queue-runs.yml": "housekeeping sweep of dead merge-queue runs, not a gate",
  // It gates the `mock` platform, which no deployable ships on.  The approval of the job
  // named no change to the alarm; whether it should alarm is open on #8868.
  "mock-runtime.yml": "the mock platform only; its place on the alarm list is undecided (#8868)",
};

/** The `workflows:` list of the alarm's `workflow_run` trigger. */
function watchlist(source: string): string[] {
  const lines = source.split("\n");
  const start = lines.findIndex((l) => /^ {4}workflows:\s*$/.test(l));
  expect(start, "ci-red-alarm.yml has no `workflows:` list").toBeGreaterThan(-1);
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const m = line.match(/^ {6}- (.+)$/);
    if (!m) break;
    // A double-quoted YAML string: `\\\\` is one backslash.
    out.push(nameOfPattern(stripQuotes(m[1].trim()).replaceAll("\\\\", "\\")));
  }
  return out;
}

const files = readdirSync(workflowsDir).filter((f) => f.endsWith(".yml"));
const read = (f: string): string => readFileSync(path.join(workflowsDir, f), "utf8");

describe("main-red alarm coverage", () => {
  it("the reader sees a name for every workflow in the repo", () => {
    expect(files.length).toBeGreaterThan(0);
    const nameless = files.filter((f) => workflowName(read(f)) === undefined);
    expect(nameless, "workflows with no top-level `name:`").toEqual([]);
  });

  it("watches every workflow that runs on `push: main`", () => {
    const watched = new Set(watchlist(read(ALARM)));
    const unwatched = files
      .filter((f) => pushesOnMain(read(f)))
      .map((f) => ({ file: f, name: workflowName(read(f)) as string }))
      .filter((w) => !watched.has(w.name))
      .map((w) => `${w.name}  (${w.file})`);
    expect(
      unwatched,
      "these gates run on main but nothing alarms when they fail — add their `name:` to ci-red-alarm.yml",
    ).toEqual([]);
  });

  it("watches every workflow that runs on a `schedule:`", () => {
    // The tier `flake-budget` can only ever describe as "flaky": a nightly gate
    // that is red every night has a steady state, not a transition, and only
    // the alarm speaks in that shape.
    const watched = new Set(watchlist(read(ALARM)));
    const unwatched = files
      .filter((f) => runsOnSchedule(read(f)) && !(f in UNWATCHED_SCHEDULES))
      .map((f) => ({ file: f, name: workflowName(read(f)) as string }))
      .filter((w) => !watched.has(w.name))
      .map((w) => `${w.name}  (${w.file})`);
    expect(
      unwatched,
      "these gates run unattended on a schedule but nothing alarms when they fail — " +
        "add their `name:` to ci-red-alarm.yml, or exempt them in UNWATCHED_SCHEDULES with a reason",
    ).toEqual([]);
  });

  it("every schedule exemption still names a real scheduled workflow", () => {
    const stale = Object.keys(UNWATCHED_SCHEDULES).filter(
      (f) => !files.includes(f) || !runsOnSchedule(read(f)),
    );
    expect(
      stale,
      "UNWATCHED_SCHEDULES entries that no longer exist or no longer run on a schedule",
    ).toEqual([]);
  });

  it("watches nothing that no longer exists (a renamed gate stops alarming silently)", () => {
    const names = new Set(files.map((f) => workflowName(read(f))));
    const stale = watchlist(read(ALARM)).filter((n) => !names.has(n));
    expect(stale, "watchlist entries matching no workflow `name:`").toEqual([]);
  });

  it("the script leaves out the same scheduled workflows", () => {
    expect([...UNWATCHED].sort()).toEqual(Object.keys(UNWATCHED_SCHEDULES).sort());
  });

  it("lists each watched workflow once", () => {
    const list = watchlist(read(ALARM));
    expect(list.length).toBe(new Set(list).size);
  });

  it("alarms only on a real failure on the default branch", () => {
    const source = read(ALARM);
    expect(source).toContain("github.event.workflow_run.conclusion == 'failure'");
    expect(source).toContain("github.event.workflow_run.head_branch == 'main'");
  });
});

// The recovery job closes an issue only when no unattended workflow's latest run on
// main fails in it.  `workflow_run` runs (PR gate's
// re-evaluations, the alarm's own) also carry head_branch=main and arrive by the
// hundred, so an unfiltered "newest N runs on main" window held no nightly at
// all and read a red nightly as green — the issue closed itself while
// Schemathesis, pairwise and SAST were still failing.  Measured 2026-11-02: 494
// of the newest 500 main runs were `workflow_run`, spanning 3.5 hours.
describe("main-red alarm recovery reads the unattended runs", () => {
  const src = readFileSync(path.resolve(here, "../../scripts/ci-red-alarm.mjs"), "utf8");

  it("the workflow's two jobs run the script's two modes", () => {
    const yml = read(ALARM);
    expect(yml).toContain("run: node scripts/ci-red-alarm.mjs red\n");
    expect(yml).toContain("run: node scripts/ci-red-alarm.mjs recovered\n");
  });

  it("queries main's runs per unattended event, never an unfiltered window", () => {
    const queries = [...src.matchAll(/`(\/actions\/runs\?[^`]*)`/g)].map((m) => m[1]);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q, "every recovery query filters by event").toContain("event=${event}");
    }
  });

  it("the event set covers both watchlist triggers and excludes workflow_run", () => {
    const m = src.match(/for \(const event of \[([^\]]*)\]\)/);
    expect(m, "recovery iterates an explicit event list").not.toBeNull();
    const events = [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    // The watchlist rule above is "push: main gates AND schedule: ones".
    expect(events).toEqual(expect.arrayContaining(["push", "schedule"]));
    expect(events).not.toContain("workflow_run");
  });
});
