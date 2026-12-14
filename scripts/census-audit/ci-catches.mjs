#!/usr/bin/env node
// Census catch rate from CI history.
//
// Reads failed `test.yml` runs, finds the census / ratchet / register test
// files each failed test job reported as `FAIL`, and classifies what the branch
// did next:
//
//   code     the next commit changed non-test source: the census stopped a defect
//   gate     the next commit changed only tests, docs or the census's own data:
//            bookkeeping (a new row, a raised pin) or a fix to the census itself
//   pending  no later commit on the PR yet (re-classified on later runs for
//            REOPEN_DAYS; after that it reads as abandoned, superseded or re-run green)
//
// A merge-queue failure is attributed to the PR it ejected (the queue branch
// names it).  Job logs live only a couple of days on this repo, so the history
// is kept in a store (--store) that each run extends: flake-budget.yml runs this
// daily and keeps the store in the `census-catches` issue.
//
//   GH_TOKEN=… node scripts/census-audit/ci-catches.mjs [--store store.json] [--since YYYY-MM-DD]
//                                                       [--markdown out.md] [--cache DIR]

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** A test file is a gate-layer file when its name says census, ratchet or one of the registers. */
export const GATE_FILE =
  /(census|ratchet|live-fences|gate-ledger|allowlist|unsupported-register|expected-failures|frozen-targets|schemathesis-waivers|typing-differential)[^/]*\.test\.ts$/;

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** The test files a vitest log reports as failed. */
export function failedFiles(log) {
  const files = new Set();
  for (const line of log.split("\n")) {
    const m = line.replace(ANSI, "").match(/\bFAIL\s+(?:\S+\s+)?(test\/\S+?\.test\.ts)/);
    if (m) files.add(m[1]);
  }
  return files;
}

/** Non-test source: anything outside test/, docs and markdown. */
export const isCode = (f) => !/^(test\/|docs\/|.*\.md$)/.test(f);

/** A merge of main into the branch moves it without answering the failure. */
export const isSyncMerge = (c) =>
  (c.parents?.length ?? 0) > 1 &&
  /^Merge (branch|remote-tracking branch|pull request) .*\bmain\b/.test(c.commit.message);

/** Per-census totals over the stored rows. */
export function tally(rows) {
  const per = new Map();
  for (const r of rows)
    for (const f of r.census) {
      const e = per.get(f) ?? { failures: 0, code: 0, gate: 0, pending: 0, prs: new Set() };
      e.failures++;
      e[r.verdict]++;
      if (r.pr) e.prs.add(r.pr);
      per.set(f, e);
    }
  return per;
}

export function markdown(store) {
  const per = tally(store.rows);
  const out = [
    `Failed \`test.yml\` runs read: **${store.runs}** (${store.jobs} failed test jobs, ${store.logsMissing} logs already expired), ` +
      `from ${store.since} to ${store.scannedThrough.slice(0, 10)}. Runs with a gate-layer \`FAIL\`: **${store.rows.length}**.`,
    "",
    "| census | failed runs | PRs | next commit changed code | only tests / gates | no follow-up yet |",
    "|---|---:|---:|---:|---:|---:|",
  ];
  for (const [f, e] of [...per].sort((a, b) => b[1].failures - a[1].failures))
    out.push(
      `| \`${f.replace(/^test\//, "")}\` | ${e.failures} | ${e.prs.size} | ${e.code} | ${e.gate} | ${e.pending} |`,
    );
  return `${out.join("\n")}\n`;
}

const REOPEN_DAYS = 14;
/** The store lives in an issue body (64 KiB), so it keeps a rolling window. */
const KEEP_DAYS = 120;
/** A run still in progress has no final log; leave the last few hours for the next pass. */
const SETTLE_MS = 6 * 3600e3;

function main() {
  const REPO = process.env.GITHUB_REPOSITORY ?? "Loom-Harness/Loc";
  const args = process.argv.slice(2);
  const opt = (name, dflt) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : dflt;
  };
  const storePath = opt("store", "");
  const cache = opt("cache", "");
  const mdOut = opt("markdown", "");
  if (cache) mkdirSync(cache, { recursive: true });

  const gh = (path, { raw = false } = {}) => {
    const key = cache && join(cache, path.replace(/[^\w.-]+/g, "_").slice(0, 200));
    if (key && existsSync(key))
      return raw ? readFileSync(key, "utf8") : JSON.parse(readFileSync(key, "utf8"));
    // A job log carries ANSI colour codes, which a current `gh` refuses to
    // print unless told to; an older `gh` has no such flag and prints them.
    const run = (flags) =>
      execFileSync("gh", ["api", ...flags, path], {
        encoding: "utf8",
        maxBuffer: 512 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
    let out;
    try {
      try {
        out = run(raw ? ["--allow-escape-sequences"] : []);
      } catch (e) {
        if (!raw || !/unknown flag/.test(String(e.stderr ?? ""))) throw e;
        out = run([]);
      }
    } catch (e) {
      // 410: the log expired; 404: the PR or commit is gone.
      if (!/HTTP 4(04|10)/.test(String(e.stderr ?? ""))) throw e;
      out = raw ? "" : "null";
    }
    if (key) writeFileSync(key, out);
    return raw ? out : JSON.parse(out);
  };

  const now = Date.now();
  const empty = {
    since: opt("since", new Date(now - 3 * 864e5).toISOString().slice(0, 10)),
    scannedThrough: "",
    runs: 0,
    jobs: 0,
    logsMissing: 0,
    rows: [],
  };
  const store =
    storePath && existsSync(storePath)
      ? { ...empty, ...JSON.parse(readFileSync(storePath, "utf8")) }
      : empty;
  const from = store.scannedThrough || `${store.since}T00:00:00Z`;
  const until = new Date(now - SETTLE_MS).toISOString().replace(/\.\d+Z$/, "Z");

  const runs = [];
  for (let page = 1; ; page++) {
    const r = gh(
      `repos/${REPO}/actions/workflows/test.yml/runs?status=failure&per_page=100&page=${page}` +
        `&created=${encodeURIComponent(`${from}..${until}`)}`,
    );
    runs.push(...(r?.workflow_runs ?? []));
    if ((r?.workflow_runs?.length ?? 0) < 100) break;
  }

  const prNumber = (run) => {
    if (run.pull_requests?.length) return run.pull_requests[0].number;
    const m = run.head_branch?.match(/pr-(\d+)-/);
    if (m) return Number(m[1]);
    return gh(`repos/${REPO}/commits/${run.head_sha}/pulls`)?.[0]?.number;
  };

  /** The commit the PR's branch moved to after `sha`, with the files it changed. */
  const nextCommit = (pr, sha) => {
    if (!pr || !sha) return undefined;
    const commits = [];
    for (let page = 1; page <= 10; page++) {
      const c = gh(`repos/${REPO}/pulls/${pr}/commits?per_page=100&page=${page}`) ?? [];
      commits.push(...c);
      if (c.length < 100) break;
    }
    let i = commits.findIndex((c) => c.sha.startsWith(sha) || sha.startsWith(c.sha));
    if (i < 0) return undefined;
    for (i += 1; i < commits.length; i++) {
      const c = gh(`repos/${REPO}/commits/${commits[i].sha}`);
      if (!c || isSyncMerge(c)) continue;
      return {
        sha: c.sha,
        message: c.commit.message.split("\n")[0].slice(0, 80),
        files: (c.files ?? []).map((f) => f.filename),
      };
    }
    return undefined;
  };
  const classify = (next) => (!next ? "pending" : next.files.some(isCode) ? "code" : "gate");

  for (const run of runs) {
    if (run.event === "schedule") continue;
    store.runs++;
    const jobs = gh(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=100`)?.jobs ?? [];
    const files = new Set();
    for (const j of jobs.filter((j) => j.conclusion === "failure" && /^test \(/.test(j.name))) {
      store.jobs++;
      const log = gh(`repos/${REPO}/actions/jobs/${j.id}/logs`, { raw: true });
      if (!log) store.logsMissing++;
      for (const f of failedFiles(log)) files.add(f);
    }
    const census = [...files].filter((f) => GATE_FILE.test(f));
    if (!census.length) continue;
    const pr = prNumber(run);
    const head =
      run.event === "merge_group" ? run.head_branch.match(/pr-\d+-([0-9a-f]+)/)?.[1] : run.head_sha;
    const next = nextCommit(pr, head);
    store.rows.push({
      run: run.id,
      event: run.event,
      created: run.created_at,
      pr,
      head,
      census,
      otherFailures: files.size - census.length,
      next: next && { sha: next.sha, message: next.message },
      verdict: classify(next),
    });
  }

  // A failure answered after the run that recorded it: look again.
  for (const r of store.rows)
    if (r.verdict === "pending" && now - Date.parse(r.created) < REOPEN_DAYS * 864e5) {
      const next = nextCommit(r.pr, r.head);
      r.next = next && { sha: next.sha, message: next.message };
      r.verdict = classify(next);
    }

  store.rows = store.rows.filter((r) => now - Date.parse(r.created) < KEEP_DAYS * 864e5);
  store.scannedThrough = until;
  if (storePath) writeFileSync(storePath, `${JSON.stringify(store)}\n`);
  const md = markdown(store);
  if (mdOut) writeFileSync(mdOut, md);
  else process.stdout.write(md);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
