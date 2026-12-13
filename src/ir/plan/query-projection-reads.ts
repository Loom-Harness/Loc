import { macroNameOf } from "../types/origin.js";
// A queryHandler body reading a QUERY-TIME projection (`P.all()`, `P.get()`,
// `P(args).all()`).
//
// The live backends answer such a read through the reader the projection's own
// derived route calls.  The frozen backends render no handler read of a
// query-time projection and keep answering the slot through that derived route,
// so the handlers and routes the `scaffoldHandlers` / `scaffoldApi` macros
// write for these reads are dropped from what a frozen backend emits, while a
// handler the author wrote is refused there
// (`read:queryProjection@queryHandler`, `src/util/post-freeze-constructs.ts`).
// A workflow's instance reads (`W.instances()`, `W.instance(k)`) are the same
// case: the frozen backends render no handler read of a workflow's instances,
// so the `List<W>Instances` / `Get<W>Instance` handlers `scaffoldHandlers`
// writes, the `<W>Instance` record they answer, their request record and the
// routes `scaffoldApi` writes to them are dropped there too, and the workflow's
// derived instance routes answer the slot.
// This module is the one place that names those handlers and routes.

import type {
  ApiIR,
  BoundedContextIR,
  QueryHandlerIR,
  RouteIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { isQueryTimeProjection } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { resolveRoute } from "./route-handler.js";

/** Whether `h` reads a query-time projection in its body. */
export function readsQueryProjection(
  h: QueryHandlerIR,
  ctx: Pick<BoundedContextIR, "projections">,
): boolean {
  const queryTime = new Set(
    (ctx.projections ?? []).filter(isQueryTimeProjection).map((p) => p.name),
  );
  let reads = false;
  const visit = (s: WorkflowStmtIR): void => {
    if (s.kind === "projection-let" && queryTime.has(s.projectionName)) reads = true;
  };
  for (const top of h.statements) walkWorkflowStmtsDeep(top, visit);
  return reads;
}

/** Whether `h` is a read a macro wrote over a query-time projection. */
export function isScaffoldedQueryRead(
  h: QueryHandlerIR,
  ctx: Pick<BoundedContextIR, "projections">,
): boolean {
  return macroNameOf(h.origin) !== undefined && readsQueryProjection(h, ctx);
}

/** Whether `h` reads a workflow's instances in its body. */
function readsWorkflowInstances(h: QueryHandlerIR): boolean {
  let reads = false;
  const visit = (s: WorkflowStmtIR): void => {
    if (s.kind === "instance-let") reads = true;
  };
  for (const top of h.statements) walkWorkflowStmtsDeep(top, visit);
  return reads;
}

/** Whether `h` is a read a macro wrote that a frozen backend does not render:
 *  over a query-time projection, or over a workflow's instances. */
function isFrozenDroppedRead(
  h: QueryHandlerIR,
  ctx: Pick<BoundedContextIR, "projections">,
): boolean {
  return (
    macroNameOf(h.origin) !== undefined &&
    (readsQueryProjection(h, ctx) || readsWorkflowInstances(h))
  );
}

/** The record a type names, through an array. */
function recordOf(t: TypeIR): string | undefined {
  if (t.kind === "array") return recordOf(t.element);
  return t.kind === "entity" ? t.name : undefined;
}

/** `ctx` without the query-time projection and workflow instance reads a macro
 *  wrote, nor the request records they take, nor the `<W>Instance` record an
 *  instance read answers. */
export function withoutScaffoldedQueryReads<C extends BoundedContextIR>(ctx: C): C {
  const dropped = (ctx.queryHandlers ?? []).filter((h) => isFrozenDroppedRead(h, ctx));
  if (dropped.length === 0) return ctx;
  const records = new Set<string>();
  for (const h of dropped) {
    for (const p of h.params) if (p.type.kind === "entity") records.add(p.type.name);
    const answered = readsWorkflowInstances(h) ? recordOf(h.returnType) : undefined;
    if (answered !== undefined) records.add(answered);
  }
  return {
    ...ctx,
    queryHandlers: (ctx.queryHandlers ?? []).filter((h) => !dropped.includes(h)),
    payloads: ctx.payloads.filter((p) => !records.has(p.name)),
  };
}

/** The routes a macro wrote to the reads `withoutScaffoldedQueryReads` drops. */
export function scaffoldedQueryRoutes(
  api: ApiIR,
  contexts: readonly BoundedContextIR[],
): ReadonlySet<RouteIR> {
  const out = new Set<RouteIR>();
  for (const route of api.routes) {
    if (route.origin?.kind !== "macro") continue;
    const routed = resolveRoute(route, contexts);
    if (
      routed?.routed.kind === "query" &&
      isFrozenDroppedRead(routed.routed.handler, routed.context)
    )
      out.add(route);
  }
  return out;
}

/** The routes of `api` an author wrote to a read a macro wrote over a
 *  query-time projection — a route a frozen backend cannot serve. */
export function authoredRoutesToScaffoldedQueryReads(
  api: ApiIR,
  contexts: readonly BoundedContextIR[],
): RouteIR[] {
  return api.routes.filter((route) => {
    if (macroNameOf(route.origin) !== undefined) return false;
    const routed = resolveRoute(route, contexts);
    return (
      routed?.routed.kind === "query" &&
      isScaffoldedQueryRead(routed.routed.handler, routed.context)
    );
  });
}
