#!/usr/bin/env node
// Keeps the "main is red" issues: `.github/workflows/ci-red-alarm.yml` runs it
// after every watched workflow finishes on `main`.
//
// There are two issues, because they ask for different things:
//
//   ci-red          the reference pair and everything shared: fix it first
//   ci-red-frozen   only frozen targets fail: it waits (docs/agent-runbook.md,
//                   "Frozen targets")
//
// The FAILED JOBS decide, not the workflow: `Pairwise combination corpus` and
// `Corpus compile gates` hold jobs of both kinds, and a workflow whose frozen
// half is always red would hide a new failure of its node half.  A job that
// names no frozen target counts as shared.
//
//   red        report the failed run on the issue of each kind that failed
//   recovered  close an issue once no workflow's latest run on `main` fails in it
//
// Both then CATCH UP: a `workflow_run` event can fail to arrive, and a job
// cut off by its own time limit ends `cancelled`, which wakes neither mode.  So each
// run also reports every workflow whose latest run on `main` is red and is on no
// issue yet.
//
// The pure half is pinned by test/system/ci-red-alarm.test.ts.
//
// Usage: GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo RUN='<workflow_run JSON>' node scripts/ci-red-alarm.mjs <red|recovered> [--dry-run]

import { pathToFileURL } from "node:url";

/** Names of frozen targets as jobs and workflows spell them.  The test holds this
 *  against `TARGET_FACTS` and `PACK_FAMILY_FACTS`. */
const FROZEN =
  /\.NET|\b(dotnet|dapper|java|spring|python|fastapi|elixir|phoenix|vanilla|liveview|heex|vue|svelte|angular|feliz|flutter|mantine|mui|chakra|primeng|vuetify|flowbite|shadcnVue|shadcnSvelte|angularMaterial|spartanNg|coreComponents|daisyui)\b/i;

/** Jobs that only repeat another job's result. */
const ECHO = /(-passed|^tests passed|^pr-gate)$/;

/** Workflows whose runs on `main` say nothing about `main`: the scheduled sweeps the
 *  watchlist leaves out (test/system/main-red-alarm-coverage.test.ts has the reasons). */
export const UNWATCHED = ["pr-gate.yml", "cancel-dead-queue-runs.yml", "mock-runtime.yml"];

/** How long the run's own event has to report it before the catch-up does. */
const GRACE_MS = 10 * 60_000;

/** A run older than this says nothing about today's `main`.  The run lists reach back
 *  a limited number of runs, not days: past their end an old failure can stand
 *  without the green run that followed it.  Two weeks hold a weekly gate's last run. */
const WINDOW_MS = 14 * 24 * 60 * 60_000;

/** @typedef {"reference" | "frozen"} Kind */

/** @type {Readonly<Record<Kind, { label: string, title: string, body: string }>>} */
export const ISSUES = {
  reference: {
    label: "ci-red",
    title: "🔴 main is red",
    body:
      "A gate of the reference pair (node, React, shadcn) or of shared code failed on `main`. " +
      "Fix or revert it first; this issue closes itself when every such gate passes again.",
  },
  frozen: {
    label: "ci-red-frozen",
    title: "🟠 main is red on frozen targets only",
    body:
      "Only frozen targets fail here. They wait, unless a shared change broke their output " +
      "without re-minting the frozen-output lock. This issue closes itself when they pass again.",
  },
};

/** @param {string} workflow @param {string} job @returns {Kind} */
export function kindOfJob(workflow, job) {
  return FROZEN.test(job) || FROZEN.test(workflow) ? "frozen" : "reference";
}

/**
 * The kinds a failed run is red in.  A failed run with no failed job (it never
 * started one) counts as shared.
 * @param {string} workflow
 * @param {ReadonlyArray<{ name: string, conclusion: string | null }>} jobs
 * @returns {Map<Kind, string[]>} kind → the jobs that failed
 */
export function kindsOfFailure(workflow, jobs) {
  const failed = jobs.filter((j) => j.conclusion === "failure" || j.conclusion === "timed_out");
  const own = failed.filter((j) => !ECHO.test(j.name));
  /** @type {Map<Kind, string[]>} */
  const out = new Map();
  for (const { name } of own.length ? own : failed) {
    const kind = own.length ? kindOfJob(workflow, name) : "reference";
    out.set(kind, [...(out.get(kind) ?? []), name]);
  }
  return out.size ? out : new Map([["reference", []]]);
}

/** Jobs that run every backend, `workflow / job`: only their log says which failed. */
const EVERY_STACK = ["Conformance full (nightly) / full"];

/**
 * The failed stacks of a job that runs them all, as jobs of their own.  A failure
 * the log ties to no stack, or a log without one, keeps the job's own name, which
 * counts as shared.
 * @param {string} job
 * @param {string} log
 * @returns {string[]}
 */
export function stacksOf(job, log) {
  const plain = log.replaceAll(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
  const failures = [...plain.matchAll(/ FAIL +(.*)$/gm)].map((m) => m[1]);
  const names = failures.map((f) => {
    const stack = / > the (\w+) stack > /.exec(f)?.[1];
    return stack ? `${job} (${stack})` : job;
  });
  return names.length ? [...new Set(names)] : [job];
}

/**
 * The newest run of every workflow.
 * @template {{ workflow_id: number, created_at: string }} R
 * @param {readonly R[]} runs
 * @returns {R[]}
 */
export function latestPerWorkflow(runs) {
  /** @type {Map<number, R>} */
  const latest = new Map();
  for (const run of runs) {
    const seen = latest.get(run.workflow_id);
    if (!seen || Date.parse(run.created_at) > Date.parse(seen.created_at)) {
      latest.set(run.workflow_id, run);
    }
  }
  return [...latest.values()];
}

/**
 * The jobs of a run, with a job that its own time limit cut off as `timed_out`.
 * GitHub ends such a job `cancelled`, like one a newer run or a person stopped; it
 * is told apart by having run for exactly a `timeout-minutes` of its workflow, or
 * for the 360 minutes GitHub allows a job that sets none.
 * @template {{ name: string, conclusion: string | null, started_at?: string | null, completed_at?: string | null }} J
 * @param {readonly J[]} jobs
 * @param {string} workflow  the workflow file's text
 * @returns {J[]}
 */
export function withTimeouts(jobs, workflow) {
  const written = [...workflow.matchAll(/^\s*timeout-minutes:\s*(\d+)\s*(?:#.*)?$/gm)];
  const limits = [360, ...written.map((m) => Number(m[1]))].map((minutes) => minutes * 60);
  return jobs.map((job) => {
    if (job.conclusion !== "cancelled" || !job.started_at || !job.completed_at) return job;
    const ran = (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000;
    return limits.some((limit) => ran >= limit && ran < limit + 90)
      ? { ...job, conclusion: "timed_out" }
      : job;
  });
}

/**
 * Runs one mode.  `call(path, { method, json })` is the GitHub API below the repo.
 * @param {"red" | "recovered"} mode
 * @param {any} run  the finished run that woke the alarm
 * @param {{ call: (path: string, init?: { method: string, json: unknown }) => Promise<any>, now?: number }} io
 */
export async function alarm(mode, run, { call, now = Date.now() }) {
  /** @param {Kind} kind */
  const openIssue = async (kind) =>
    (await call(`/issues?state=open&labels=${ISSUES[kind].label}&per_page=1`))[0];

  /** @param {any} r */
  const jobsOf = async (r) => {
    const jobs = [];
    for (let page = 1; ; page++) {
      const batch = (await call(`/actions/runs/${r.id}/jobs?per_page=100&page=${page}`)).jobs;
      jobs.push(...batch);
      if (batch.length < 100) break;
    }
    for (const j of jobs.filter((x) => x.conclusion === "failure")) {
      if (!EVERY_STACK.includes(`${r.name} / ${j.name}`)) continue;
      const stacks = stacksOf(j.name, await call(`/actions/jobs/${j.id}/logs`));
      jobs.splice(jobs.indexOf(j), 1, ...stacks.map((name) => ({ ...j, name })));
    }
    if (!jobs.some((j) => j.conclusion === "cancelled")) return jobs;
    const file = await call(`/contents/${r.path.split("@")[0]}?ref=${r.head_sha}`);
    return withTimeouts(jobs, Buffer.from(file.content, "base64").toString("utf8"));
  };

  /** The kinds a run is red in; none for one that was only cancelled. @param {any} r */
  const kindsOf = async (r) => {
    const jobs = await jobsOf(r);
    const cutOff = jobs.some((j) => j.conclusion === "timed_out");
    return r.conclusion === "cancelled" && !cutOff ? new Map() : kindsOfFailure(r.name, jobs);
  };

  /** @param {any} r @param {Map<Kind, string[]>} kinds */
  const report = async (r, kinds) => {
    // The reference pair's first: it must not be lost if the second write fails.
    for (const kind of /** @type {Kind[]} */ (Object.keys(ISSUES))) {
      const jobs = kinds.get(kind);
      if (!jobs) continue;
      const which = jobs.length ? `: ${jobs.map((j) => `\`${j}\``).join(", ")}` : "";
      const how = r.conclusion === "cancelled" ? "ran into its time limit" : "failed";
      const line = `- **${r.name}** ${how} on \`${r.head_sha.slice(0, 8)}\` — [run](${r.html_url})${which}`;
      const issue = await openIssue(kind);
      if (issue) {
        await call(`/issues/${issue.number}/comments`, { method: "POST", json: { body: line } });
      } else {
        const { label, title, body } = ISSUES[kind];
        const json = { title, body: `${body}\n\n${line}`, labels: [label] };
        await call("/issues", { method: "POST", json });
      }
    }
  };

  if (mode === "red") await report(run, await kindsOf(run));

  // Read per UNATTENDED event.  `workflow_run` runs (PR gate's re-evaluations and
  // this alarm's own) also carry head_branch=main and arrive by the hundred: an
  // unfiltered window spans a few hours, holds no nightly at all, and reads a red
  // nightly as green.
  const runs = [];
  for (const event of ["push", "schedule", "workflow_dispatch"]) {
    for (let page = 1; page <= 3; page++) {
      const batch = (
        await call(
          `/actions/runs?branch=main&status=completed&event=${event}&per_page=100&page=${page}`,
        )
      ).workflow_runs;
      runs.push(...batch);
      if (batch.length < 100) break;
    }
  }
  const latest = latestPerWorkflow(runs).filter(
    (r) =>
      !UNWATCHED.includes(r.path.split("@")[0].split("/").at(-1)) &&
      now - Date.parse(r.created_at) < WINDOW_MS,
  );
  const suspects = latest.filter((r) =>
    ["failure", "cancelled", "timed_out", "startup_failure"].includes(r.conclusion),
  );

  // What each open issue already names.  A run on an issue is red in that kind, so
  // its jobs need no reading: the token's hourly calls are shared with `pr-gate`.
  /** @type {Map<Kind, { issue: any, text: string }>} */
  const open = new Map();
  const since = suspects.map((r) => r.created_at).sort()[0];
  for (const kind of /** @type {Kind[]} */ (Object.keys(ISSUES))) {
    const issue = await openIssue(kind);
    if (!issue) continue;
    let text = issue.body ?? "";
    for (let page = 1; since; page++) {
      const batch = await call(
        `/issues/${issue.number}/comments?since=${since}&per_page=100&page=${page}`,
      );
      text += batch.map((/** @type {any} */ c) => `\n${c.body}`).join("");
      if (batch.length < 100) break;
    }
    open.set(kind, { issue, text });
  }

  /** @type {Map<Kind, string[]>} */
  const stillRed = new Map();
  for (const r of suspects) {
    const named = [...open]
      .filter(([, { text }]) => new RegExp(`/actions/runs/${r.id}\\b`).test(text))
      .map(([kind]) => kind);
    const kinds = named.length ? undefined : await kindsOf(r);
    for (const kind of kinds?.keys() ?? named) {
      stillRed.set(kind, [...(stillRed.get(kind) ?? []), r.name]);
    }
    const settled = now - Date.parse(r.updated_at) > GRACE_MS;
    if (kinds?.size && settled) await report(r, kinds);
  }
  if (mode === "red") return;

  for (const [kind, { issue }] of open) {
    const names = stillRed.get(kind);
    if (names) {
      console.log(`#${issue.number} stays open, still red: ${names.join(", ")}`);
      continue;
    }
    const hours = Math.round((now - Date.parse(issue.created_at)) / 36e5);
    const span = hours >= 48 ? `${Math.round(hours / 24)}d` : `${hours}h`;
    await call(`/issues/${issue.number}/comments`, {
      method: "POST",
      json: {
        body:
          `✅ **Green again**: no workflow's latest run on \`main\` fails here ` +
          `(confirmed after **${run.name}** on \`${run.head_sha.slice(0, 8)}\`, [run](${run.html_url})).\n\n` +
          `Red for **${span}** (opened ${issue.created_at}, ${latest.length} workflows checked).`,
      },
    });
    await call(`/issues/${issue.number}`, {
      method: "PATCH",
      json: { state: "closed", state_reason: "completed" },
    });
  }
}

/** The GitHub API; with `--dry-run` a write is printed instead.
 *  @param {string} path @param {{ method: string, json: unknown }} [init] */
async function github(path, init) {
  const method = init?.method ?? "GET";
  if (process.argv.includes("--dry-run") && method !== "GET") {
    console.log(`[dry run] ${method} ${path} ${JSON.stringify(init?.json)}`);
    return {};
  }
  const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    },
    body: init && JSON.stringify(init.json),
  });
  if (!res.ok) throw new Error(`${res.status} ${method} ${path}`);
  return path.endsWith("/logs") ? res.text() : res.json();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [mode] = process.argv.slice(2);
  const run = JSON.parse(process.env.RUN ?? "null");
  if (!run || (mode !== "red" && mode !== "recovered")) {
    throw new Error("usage: RUN='<workflow_run JSON>' ci-red-alarm.mjs <red|recovered>");
  }
  await alarm(mode, run, { call: github });
}
