// The non-2xx statuses the read routes outside the derived aggregate surface
// declare: a workflow's instance list and instance-by-id reads, and a folded
// projection's list and by-key reads, and an aggregate's history read.
//
// Each route answers the forbidden rung only when its read gate exists, the
// not-found rung where it addresses one row, and the field-invalid rung where
// it validates a uuid path parameter; each rung is resolved through the context's
// `httpStatus` map.  A backend's route and the reference OpenAPI document
// (`src/system/openapi.ts`) both publish this set, so neither can declare a
// status the other does not.

import type { BoundedContextIR, FindIR, ProjectionIR, WorkflowIR } from "../types/loom-ir.js";
import { wireStatus } from "../util/wire-policy.js";
import { findLadder, instanceLadder, ladderPredicates, projectionLadder } from "./gate-ladder.js";
import { projectionQueryParams } from "./projection-params.js";

const ascending = (statuses: readonly number[]): number[] =>
  [...new Set(statuses)].sort((a, b) => a - b);

/** The statuses of a workflow's two instance reads. */
export function workflowInstanceRouteStatuses(
  wf: WorkflowIR,
  ctx: Pick<BoundedContextIR, "structuralErrorStatuses">,
): { readonly list: number[]; readonly byId: number[] } {
  const forbidden =
    ladderPredicates(instanceLadder(wf)).length > 0
      ? [wireStatus("forbidden", ctx.structuralErrorStatuses)]
      : [];
  return {
    list: ascending(forbidden),
    byId: ascending([
      ...forbidden,
      wireStatus("not-found", ctx.structuralErrorStatuses),
      wireStatus("field-invalid"),
    ]),
  };
}

/** The statuses of a folded projection's two reads.  The key is any string,
 *  so the by-key read parses nothing it can refuse. */
export function projectionRouteStatuses(
  p: ProjectionIR,
  ctx: Pick<BoundedContextIR, "structuralErrorStatuses">,
): { readonly list: number[]; readonly byKey: number[] } {
  const forbidden =
    ladderPredicates(projectionLadder(p)).length > 0
      ? [wireStatus("forbidden", ctx.structuralErrorStatuses)]
      : [];
  return {
    list: ascending(forbidden),
    byKey: ascending([...forbidden, wireStatus("not-found", ctx.structuralErrorStatuses)]),
  };
}

/** The statuses of a query-time projection's read: forbidden where it is
 *  gated, field-invalid where it parses query parameters. */
export function queryProjectionRouteStatuses(p: ProjectionIR, ctx: BoundedContextIR): number[] {
  const forbidden =
    ladderPredicates(projectionLadder(p)).length > 0
      ? [wireStatus("forbidden", ctx.structuralErrorStatuses)]
      : [];
  const refusable = projectionQueryParams(p, ctx).length > 0;
  return ascending([...forbidden, ...(refusable ? [wireStatus("field-invalid")] : [])]);
}

/** The statuses of an aggregate's history read (`GET …/{id}/history`). */
export function historyRouteStatuses(
  historyFind: FindIR,
  ctx: Pick<BoundedContextIR, "structuralErrorStatuses">,
): number[] {
  const forbidden =
    ladderPredicates(findLadder(historyFind)).length > 0
      ? [wireStatus("forbidden", ctx.structuralErrorStatuses)]
      : [];
  return ascending([
    ...forbidden,
    wireStatus("not-found", ctx.structuralErrorStatuses),
    wireStatus("field-invalid"),
  ]);
}
