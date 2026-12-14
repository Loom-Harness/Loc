// Cell selection for a CI matrix that mixes a node cell with frozen-backend
// cells (docs/ci-gating.md → "Frozen-target legs").  A workflow whose matrix
// spans every backend cannot be skipped whole by `frozen-scope`: its node cells
// keep their own tier (merge queue, per-PR paths, or label) while its frozen
// cells follow the frozen-scope decision — re-mint, `run-frozen`, nightly,
// dispatch, never `merge_group`.
//
// The workflow's `cells` job runs this once per matrix and feeds the output to
// `strategy.matrix: ${{ fromJSON(...) }}`.
//
//   CELLS      JSON array of matrix cells; a frozen-backend cell carries `frozen: true`
//   NODE_LABEL the `run-*` label (applied now or already on the PR) that opts the
//              node cells in on a pull request,
//              or empty when the workflow's PR trigger is already path-scoped
//   OUT_PREFIX output-name prefix ("" → `matrix` / `any`; "flat" → `flat_matrix` / `flat_any`)
//
// The frozen decision itself is `decide()` in frozen-scope.mjs.

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { decide, readScopeInput } from "./frozen-scope.mjs";

/**
 * @param {{ event: string, eventLabel: string, labels?: string[], nodeLabel: string, cells: Array<Record<string, unknown>>, frozenRun: boolean }} input
 * @returns {Array<Record<string, unknown>>} the cells to run, `frozen` marker removed
 */
export function selectCells({ event, eventLabel, labels = [], nodeLabel, cells, frozenRun }) {
  const nodeRuns =
    event !== "pull_request" ||
    !nodeLabel ||
    eventLabel === nodeLabel ||
    labels.includes(nodeLabel);
  return cells
    .filter((c) => (c.frozen ? frozenRun : nodeRuns))
    .map(({ frozen: _frozen, ...rest }) => rest);
}

function main() {
  const scope = readScopeInput();
  const include = selectCells({
    event: scope.event,
    eventLabel: process.env.EVENT_LABEL ?? "",
    labels: scope.labels,
    nodeLabel: process.env.NODE_LABEL ?? "",
    cells: JSON.parse(process.env.CELLS ?? "[]"),
    frozenRun: decide(scope),
  });
  const prefix = process.env.OUT_PREFIX ? `${process.env.OUT_PREFIX}_` : "";
  console.log(
    `event=${scope.event} -> ${include.map((c) => c.backend ?? c.caller).join(",") || "(none)"}`,
  );
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `${prefix}matrix=${JSON.stringify({ include })}\n${prefix}any=${include.length > 0}\n`,
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
