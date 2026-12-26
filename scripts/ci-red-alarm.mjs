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
//   red        comment on the open issue of each kind that failed, or open one
//   recovered  close an issue once no workflow's latest run on `main` fails in it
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

const DRY = process.argv.includes("--dry-run");

/** @param {string} path @param {RequestInit & { json?: unknown }} [init] */
async function api(path, init = {}) {
  const method = init.method ?? "GET";
  if (DRY && method !== "GET") {
    console.log(`[dry run] ${method} ${path} ${JSON.stringify(init.json)}`);
    return {};
  }
  const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
  if (!res.ok) throw new Error(`${res.status} ${method} ${path}`);
  return res.json();
}

/** @param {number} runId */
async function jobsOf(runId) {
  const jobs = [];
  for (let page = 1; ; page++) {
    const batch = (await api(`/actions/runs/${runId}/jobs?per_page=100&page=${page}`)).jobs;
    jobs.push(...batch);
    if (batch.length < 100) return jobs;
  }
}

/** @param {Kind} kind */
const openIssue = async (kind) =>
  (await api(`/issues?state=open&labels=${ISSUES[kind].label}&per_page=1`))[0];

/** @param {any} run */
async function red(run) {
  for (const [kind, jobs] of kindsOfFailure(run.name, await jobsOf(run.id))) {
    const which = jobs.length ? `: ${jobs.map((j) => `\`${j}\``).join(", ")}` : "";
    const line = `- **${run.name}** failed on \`${run.head_sha.slice(0, 8)}\` — [run](${run.html_url})${which}`;
    const issue = await openIssue(kind);
    if (issue) {
      await api(`/issues/${issue.number}/comments`, { method: "POST", json: { body: line } });
    } else {
      const { label, title, body } = ISSUES[kind];
      await api("/issues", {
        method: "POST",
        json: { title, body: `${body}\n\n${line}`, labels: [label] },
      });
    }
  }
}

/** @param {any} run  the green run that woke the job */
async function recovered(run) {
  /** @type {[Kind, any][]} */
  const open = [];
  for (const kind of /** @type {Kind[]} */ (Object.keys(ISSUES))) {
    const issue = await openIssue(kind);
    if (issue) open.push([kind, issue]);
  }
  if (!open.length) return;

  // Read per UNATTENDED event.  `workflow_run` runs (PR gate's re-evaluations and
  // this alarm's own) also carry head_branch=main and arrive by the hundred: an
  // unfiltered window spans a few hours, holds no nightly at all, and reads a red
  // nightly as green.
  const runs = [];
  for (const event of ["push", "schedule", "workflow_dispatch"]) {
    for (let page = 1; page <= 3; page++) {
      const batch = (
        await api(
          `/actions/runs?branch=main&status=completed&event=${event}&per_page=100&page=${page}`,
        )
      ).workflow_runs;
      runs.push(...batch);
      if (batch.length < 100) break;
    }
  }
  const latest = latestPerWorkflow(runs);
  /** @type {Map<Kind, string[]>} */
  const stillRed = new Map();
  for (const r of latest.filter((x) => x.conclusion === "failure")) {
    for (const kind of kindsOfFailure(r.name, await jobsOf(r.id)).keys()) {
      stillRed.set(kind, [...(stillRed.get(kind) ?? []), r.name]);
    }
  }

  for (const [kind, issue] of open) {
    const names = stillRed.get(kind);
    if (names) {
      console.log(`#${issue.number} stays open, still red: ${names.join(", ")}`);
      continue;
    }
    const hours = Math.round((Date.now() - Date.parse(issue.created_at)) / 36e5);
    const span = hours >= 48 ? `${Math.round(hours / 24)}d` : `${hours}h`;
    await api(`/issues/${issue.number}/comments`, {
      method: "POST",
      json: {
        body:
          `✅ **Green again**: no workflow's latest run on \`main\` fails here ` +
          `(confirmed after **${run.name}** on \`${run.head_sha.slice(0, 8)}\`, [run](${run.html_url})).\n\n` +
          `Red for **${span}** (opened ${issue.created_at}, ${latest.length} workflows checked).`,
      },
    });
    await api(`/issues/${issue.number}`, {
      method: "PATCH",
      json: { state: "closed", state_reason: "completed" },
    });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [mode] = process.argv.slice(2);
  const run = JSON.parse(process.env.RUN ?? "null");
  if (!run || (mode !== "red" && mode !== "recovered")) {
    throw new Error("usage: RUN='<workflow_run JSON>' ci-red-alarm.mjs <red|recovered>");
  }
  await (mode === "red" ? red(run) : recovered(run));
}
