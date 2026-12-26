import type { ChainHistory } from "../../ir/plan/migration-chains.js";

// Where a backend lays out the migration chains it applies (`chainHistories`):
// one folder per chain, so a context's chain — its files and, through its own
// history table, its applied record — can move to another deployable whole.
// The runners that read a manifest (node, python) find the chains, their order
// and their history schemas in `chains.json` beside the folders.

/** The manifest listing the chain folders in apply order, each with the schema
 *  its history table lives in and, on a deployable with several databases, the
 *  databases it is applied in (`ChainHistory.databases`).  A chain applied in
 *  several passes is listed once per pass, every one but its last with the
 *  migration it stops after (`through`). */
export const CHAIN_MANIFEST = "chains.json";

/** A chain's folder under a backend's migrations root:
 *  `contexts/<Context>` or `deployables/<deployable>`. */
export function chainFolder(h: Pick<ChainHistory, "kind" | "name">): string {
  return `${h.kind === "context" ? "contexts" : "deployables"}/${h.name}`;
}

/** The manifest's text for `chains`, in apply order. */
export function renderChainManifest(
  chains: readonly (Pick<ChainHistory, "kind" | "name" | "schema" | "databases"> & {
    through?: string;
  })[],
): string {
  const rows = chains.map((h) => ({
    folder: chainFolder(h),
    schema: h.schema,
    ...(h.through === undefined ? {} : { through: h.through }),
    ...(h.databases ? { databases: h.databases } : {}),
  }));
  return `${JSON.stringify({ chains: rows }, null, 2)}\n`;
}
