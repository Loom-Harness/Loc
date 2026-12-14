// The scope decision for the frozen-target CI legs (docs/ci-gating.md →
// "Frozen-target legs").  A frozen target's generated output is locked by
// `test/system/frozen-output-lock-<k>.test.ts` in the fast suite, so a leg that
// compiles or boots only frozen targets can fail only after the lock is
// re-minted (`LOOM_FROZEN_OUTPUT_UPDATE=1`), which rewrites the shard locks.
//
// A frozen leg therefore runs
//   - on a pull request whose diff touches the lock (`FROZEN_LOCK_PATHS`);
//   - on a pull request carrying the `run-frozen` label;
//   - nightly on `main` (`schedule`) and on `workflow_dispatch`;
// and never in the merge queue (`merge_group`): a PR that re-mints the lock ran
// its legs on its own head, and `pr-gate` carries that verdict to the queue.
//
// `.github/workflows/frozen-scope.yml` runs this once per frozen workflow;
// `test/system/frozen-scope.test.ts` pins the decision.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const FROZEN_LABEL = "run-frozen";

/** Exactly what a re-mint rewrites, plus the lock's inputs and its helper. */
export const FROZEN_LOCK_PATHS = [
  /^test\/system\/frozen-output\//,
  /^test\/fixtures\/frozen-output\//,
  /^test\/_helpers\/frozen-output-lock\.ts$/,
];

export function touchesFrozenLock(files) {
  return files.some((f) => FROZEN_LOCK_PATHS.some((re) => re.test(f)));
}

/**
 * @param {{ event: string, labels: string[], files: string[] }} input
 * @returns {boolean} whether the frozen legs run
 */
export function decide({ event, labels, files }) {
  switch (event) {
    case "schedule":
    case "workflow_dispatch":
      return true;
    case "pull_request":
      return labels.includes(FROZEN_LABEL) || touchesFrozenLock(files);
    default:
      // merge_group and anything else: the PR's own run is the verdict.
      return false;
  }
}

/** The decision's inputs from the workflow environment (files fetched only when needed). */
export function readScopeInput(env = process.env) {
  const event = env.EVENT ?? "";
  const labels = (env.LABELS ?? "").split(",").filter(Boolean);
  let files = [];
  if (event === "pull_request" && !labels.includes(FROZEN_LABEL)) {
    const out = execFileSync(
      "gh",
      [
        "api",
        "--paginate",
        `repos/${env.REPO}/pulls/${env.PR}/files?per_page=100`,
        "--jq",
        ".[].filename",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    files = out.split("\n").filter(Boolean);
  }
  return { event, labels, files };
}

function main() {
  const { event, labels, files } = readScopeInput();
  const run = decide({ event, labels, files });
  console.log(`event=${event} labels=${labels.join(",")} files=${files.length} -> run=${run}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
