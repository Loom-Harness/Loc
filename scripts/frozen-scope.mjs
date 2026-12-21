// The scope decision for the frozen-target CI legs (docs/ci-gating.md →
// "Frozen-target legs").  A frozen target's generated output is locked by
// `test/system/frozen-output-lock-<k>.test.ts` in the fast suite, so a leg that
// compiles or boots only frozen targets can fail only after the lock is
// re-minted (`LOOM_FROZEN_OUTPUT_UPDATE=1`).  A re-mint alone does not wake them:
// the nightly run on `main` is the check, and a PR that wants one sooner asks
// for it with the label.
//
// A frozen leg therefore runs
//   - on a pull request carrying the `run-frozen` label;
//   - nightly on `main` (`schedule`) and on `workflow_dispatch`;
// and never in the merge queue (`merge_group`).
//
// `.github/workflows/frozen-scope.yml` runs this once per frozen workflow;
// `test/system/frozen-scope.test.ts` pins the decision.

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const FROZEN_LABEL = "run-frozen";

/**
 * @param {{ event: string, labels: string[] }} input
 * @returns {boolean} whether the frozen legs run
 */
export function decide({ event, labels }) {
  switch (event) {
    case "schedule":
    case "workflow_dispatch":
      return true;
    case "pull_request":
      return labels.includes(FROZEN_LABEL);
    default:
      // merge_group and anything else: the PR's own run is the verdict.
      return false;
  }
}

/** The decision's inputs from the workflow environment. */
export function readScopeInput(env = process.env) {
  const event = env.EVENT ?? "";
  const labels = (env.LABELS ?? "").split(",").filter(Boolean);
  return { event, labels };
}

function main() {
  const { event, labels } = readScopeInput();
  const run = decide({ event, labels });
  console.log(`event=${event} labels=${labels.join(",")} -> run=${run}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
