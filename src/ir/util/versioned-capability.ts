// -------------------------------------------------------------------------
// Shared "does this aggregate carry the `optimisticallyConcurrent` capability?" predicate.
//
// `aggregate X is optimisticallyConcurrent` (prelude.ts) contributes a single
// synthetic field, `token rowVersion: int = 1`: the client sees the version of the
// row and can send it back as `If-Match`.
//
// That is all it decides on node, where every row has the counter and every save is
// checked (`countsRowVersion` in `ir/enrich/version-check.ts`).  The frozen backends
// have the `row_version` column and the guarded write (`UPDATE … WHERE id = $1 AND
// row_version = $2`, 409 when it matches no row) only for an aggregate with it.
//
// It lives at IR level (`ir/util/`) so the validator, the system migrations
// builder, and every backend import it DOWN the pipeline — never re-deriving
// the gate per-backend (the drift trap `aggHasAuditedTarget` was factored out
// to avoid).  Mirrors the `agg.capabilities?.includes("tenantOwned")` /
// `agg.uniqueKeys?.length` gating style used by the sibling capabilities.
//
// Platform-neutral and browser-safe — a pure structural read off the resolved
// IR, no Node-only APIs.
// -------------------------------------------------------------------------
import type { AggregateIR } from "../types/loom-ir.js";

/** True when the aggregate declares the built-in `optimisticallyConcurrent` capability:
 *  its `rowVersion` field, and that field's `token` access on the wire, follow from it. */
export function aggregateIsVersioned(agg: Pick<AggregateIR, "capabilities">): boolean {
  return agg.capabilities?.includes("optimisticallyConcurrent") ?? false;
}
