#!/usr/bin/env node
// May this merge-queue run of a workflow be skipped, because the pull request
// already ran the same workflow, green, on exactly this tree?
//
// The queue tests `main` + the PR.  When the PR's head already contains the `main`
// it is merged onto, that is the tree the PR's own checks tested, and running
// them again can only repeat the answer.
//
// EVERYTHING IN DOUBT RUNS.  The answer is "skip" only when each of these is
// proven; a missing fact, an API error or a crash is not a proof:
//
//   1. the group commit is a merge of its base and the head of the PR that the
//      queue branch names;
//   2. the PR's head contains that base.  So the merge ref the PR's checks ran on
//      (`main` of that moment + head) had the head's own tree, whenever they ran;
//   3. the group's tree is the head's tree;
//   4. the PR has always been a PR against `main`, and its head belongs to no other
//      PR.  Checks run on the PR's base of that moment and are found by the head
//      alone, so a retargeted PR, or a second PR with the same head, brings green
//      runs of another tree;
//   5. `pr-gate` on that head has passed and is not being evaluated again;
//   6. THIS workflow has a `pull_request` run on that head, its newest run is
//      finished and green, and the job the queue waits for succeeded in it.  A
//      workflow that a `paths:` filter or a draft kept from running has not.
//
// Gates that only the queue runs (tenancy, channels, api-call, the OIDC compose
// leg) do not call this: rule 6 could not hold for them.
//
// The caller's jobs carry `!cancelled()` and compare the output with 'true', so
// this job failing or timing out runs them (docs/ci-gating.md, "The same tree is
// not tested twice").  The rules are pinned by test/system/queue-same-tree.test.ts.
//
// Usage (in a `merge_group` run): node scripts/queue-same-tree.mjs <workflow file> <job name[*]>

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The PR and base a queue branch names: `gh-readonly-queue/main/pr-<n>-<base sha>`. */
export function parseQueueRef(ref) {
  const m = /^(?:refs\/heads\/)?gh-readonly-queue\/main\/pr-(\d+)-([0-9a-f]{40})$/.exec(ref ?? "");
  return m ? { pr: Number(m[1]), base: m[2] } : null;
}

/** A job name, or with a trailing `*` every name that starts so (a matrix). */
const matches = (want, name) =>
  want.endsWith("*") ? name.startsWith(want.slice(0, -1)) : name === want;

const newest = (list) =>
  [...list].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];

/**
 * @param {import("./queue-same-tree.mjs").Facts} f
 * @returns {{ skip: boolean, why: string }}
 */
export function decide(f) {
  const run = (why) => ({ skip: false, why });
  if (f.event !== "merge_group") return run(`event ${f.event} is not the merge queue`);
  const ref = parseQueueRef(f.ref);
  if (!ref) return run(`not a queue branch: ${f.ref}`);
  if (!f.job) return run("no job to look for");

  // 1. What the group commit is made of.
  const { group, head } = f;
  if (!group || !head) return run("the group commit or the PR head could not be read");
  if (group.parents.length !== 2)
    return run(`the group commit has ${group.parents.length} parents`);
  if (group.parents[0] !== ref.base)
    return run("the group is not built on the base its branch names");
  if (group.parents[1] !== head.sha) return run("the group does not merge the PR's current head");
  if (f.pr?.number !== ref.pr || f.pr.head !== head.sha) return run("the PR's head has moved");

  // 2 and 3. The PR's checks saw this tree.
  if (f.baseInHead !== true) return run("the PR's head does not contain the base");
  if (!group.tree || group.tree !== head.tree) return run("the trees differ");

  // 4. They saw it as a merge into `main`.
  if (f.pr.base !== "main") return run(`the PR's base is ${f.pr.base}`);
  if (f.retargeted !== false) return run("the PR's base was changed, or nobody could say");
  const owners = f.headPulls ?? [];
  if (owners.length !== 1 || owners[0].number !== ref.pr || owners[0].base !== "main") {
    return run("the head is not this PR's alone, against main");
  }

  // 5. The PR's verdict.
  const gates = f.gates ?? [];
  if (!gates.length) return run("no pr-gate on the PR's head");
  if (gates.some((g) => g.status !== "completed")) return run("pr-gate is being evaluated");
  const gate = newest(gates.map((g) => ({ ...g, created_at: g.started_at })));
  if (gate.conclusion !== "success") return run(`pr-gate is ${gate.conclusion}`);

  // 6. This workflow, on that head.
  const runs = (f.runs ?? []).filter((r) => r.event === "pull_request" && r.head_sha === head.sha);
  if (!runs.length) return run("this workflow did not run on the PR's head");
  if (runs.some((r) => r.status !== "completed"))
    return run("a run of this workflow is in progress");
  const last = newest(runs);
  if (last.conclusion !== "success") return run(`the PR's run is ${last.conclusion}`);
  if (f.jobsOf !== last.id) return run("the jobs read are not the newest run's");
  const jobs = (f.jobs ?? []).filter((j) => matches(f.job, j.name));
  if (!jobs.length) return run(`the PR's run has no job "${f.job}"`);
  if (jobs.some((j) => j.status !== "completed" || j.conclusion !== "success")) {
    return run(`"${f.job}" did not succeed in the PR's run`);
  }
  return { skip: true, why: `run ${last.id} tested tree ${head.tree} on PR #${ref.pr}` };
}

const API = "https://api.github.com";

/** Every page of a list, or an error: a cut-off list is not a fact.  `key` names
 *  the list in the answer; without it the answer is the list. */
async function all(get, path, key) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const body = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    const list = key ? body[key] : body;
    if (!Array.isArray(list)) throw new Error(`no ${key ?? "list"} in ${path}`);
    out.push(...list);
    if (list.length < 100) return out;
  }
  throw new Error(`${path} has more than 20 pages`);
}

/** Read what `decide` needs.  Throws when any of it cannot be read. */
export async function readFacts({ event, ref, sha, workflow, job, get }) {
  const base = { event, ref, job };
  const queue = parseQueueRef(ref);
  if (event !== "merge_group" || !queue) return base;
  const commit = async (s) => {
    const c = await get(`/git/commits/${s}`);
    return { sha: c.sha, tree: c.tree.sha, parents: c.parents.map((p) => p.sha) };
  };
  const group = await commit(sha);
  if (group.parents.length !== 2) return { ...base, group };
  const pull = await get(`/pulls/${queue.pr}`);
  const pr = { number: pull.number, head: pull.head.sha, base: pull.base.ref };
  const head = await commit(group.parents[1]);
  // `ahead` or `identical`: everything in the base is in the head.
  const cmp = await get(`/compare/${queue.base}...${head.sha}?per_page=1`);
  const baseInHead = cmp.merge_base_commit.sha === queue.base;
  const events = await all(get, `/issues/${queue.pr}/events`);
  const retargeted = events.some((e) => e.event === "base_ref_changed");
  const headPulls = (await all(get, `/commits/${head.sha}/pulls`)).map((p) => ({
    number: p.number,
    base: p.base.ref,
  }));
  const gates = await all(
    get,
    `/commits/${head.sha}/check-runs?check_name=pr-gate&filter=all`,
    "check_runs",
  );
  const runs = await all(
    get,
    `/actions/workflows/${workflow}/runs?head_sha=${head.sha}`,
    "workflow_runs",
  );
  const last = newest(runs.filter((r) => r.event === "pull_request"));
  const jobs = last ? await all(get, `/actions/runs/${last.id}/jobs?filter=latest`, "jobs") : [];
  return {
    ...base,
    group,
    head,
    pr,
    baseInHead,
    retargeted,
    headPulls,
    gates,
    runs,
    jobs,
    jobsOf: last?.id,
  };
}

/** The answer; anything thrown on the way is "run everything". */
export async function answer(input) {
  try {
    return decide(await readFacts(input));
  } catch (e) {
    return { skip: false, why: `could not read the facts: ${e instanceof Error ? e.message : e}` };
  }
}

async function main() {
  const [workflow, job] = process.argv.slice(2);
  if (!workflow || !job) throw new Error("usage: queue-same-tree.mjs <workflow file> <job name>");
  const env = process.env;
  const get = async (path) => {
    const res = await fetch(`${API}/repos/${env.GITHUB_REPOSITORY}${path}`, {
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`${res.status} ${path}`);
    return res.json();
  };
  const { skip, why } = await answer({
    event: env.GITHUB_EVENT_NAME,
    ref: env.GITHUB_REF,
    sha: env.GITHUB_SHA,
    workflow,
    job,
    get,
  });
  const line = `${skip ? "SKIP" : "RUN"} ${workflow}: ${why}`;
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `skip=${skip}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
