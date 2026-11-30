// The rows an entry reads or writes, each named as the `rowScope(target,
// access)` it goes through.
//
// Every entry on `entrySurface` carries these as `rowScopes`, and every entry
// kind states in `ENTRY_KINDS` whether it always names one (`always`), names
// the aggregates its body reaches (`body`), or reads no rows (`none`).  So an
// entry kind cannot be added without a row-scope stance, and a reader of an
// entry's rows takes the target from here instead of working it out from the
// route: `test/system/route-scope-census.test.ts` holds both.
//
// A target is the aggregate whose `rowScope` the read or write applies, a
// workflow's instance rows (scoped by the floor and the workflow's instance
// gate), or a folded projection's own rows (scoped by its fold tenancy).

import type {
  AggregateIR,
  BoundedContextIR,
  ProjectionIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection, isQueryTimeProjection } from "../types/projection.js";
import { aggregateHasFileField } from "../util/file-field.js";
import { projectionSourceAggregate, projectionSourceContext } from "../util/projection-source.js";
import type { RowAccess } from "../util/row-scope.js";
import { reposNeeded } from "./repos-needed.js";

/** How an entry reaches an aggregate's rows.
 *
 *  - `route` — the aggregate the derived route is for;
 *  - `body` — an aggregate a handler, workflow or reactor body reaches through
 *    its repository;
 *  - `projectionSource` — a query-time projection's `from` source;
 *  - `projectionJoin` — an aggregate a projection `join`s;
 *  - `fileHolder` — an aggregate holding a `File` field, through which a file
 *    is read. */
export type RowScopeVia = "route" | "body" | "projectionSource" | "projectionJoin" | "fileHolder";

export type RowScopeTarget =
  | {
      readonly kind: "aggregate";
      readonly context: string;
      readonly aggregate: string;
      readonly access: RowAccess;
      readonly via: RowScopeVia;
    }
  | { readonly kind: "workflowInstance"; readonly context: string; readonly workflow: string }
  | { readonly kind: "projectionRows"; readonly context: string; readonly projection: string };

/** Whether an entry kind names row-scope targets: always, the ones its body
 *  reaches (possibly none), or never. */
export type EntryRows = "always" | "body" | "none";

type Ctx = Pick<BoundedContextIR, "name" | "aggregates">;

const aggregate = (
  context: string,
  agg: string,
  access: RowAccess,
  via: RowScopeVia,
): RowScopeTarget => ({ kind: "aggregate", context, aggregate: agg, access, via });

/** A derived aggregate route's targets: a read reads its aggregate, a create
 *  writes it, and an instance mutation loads it through its read scope and
 *  then checks its write scope. */
export function aggregateRouteTargets(
  context: string,
  agg: string,
  shape: "read" | "create" | "mutation",
): RowScopeTarget[] {
  if (shape === "read") return [aggregate(context, agg, "read", "route")];
  if (shape === "create") return [aggregate(context, agg, "write", "route")];
  return [aggregate(context, agg, "read", "route"), aggregate(context, agg, "write", "route")];
}

/** The source aggregate a query-time projection's read applies the row scope
 *  of, and its home context: undefined for a workflow / projection source, a
 *  source whose home context is not among `contexts`, or no source. */
export function projectionSourceTarget<C extends Ctx>(
  p: ProjectionIR,
  host: C,
  contexts: readonly C[],
): { agg: C["aggregates"][number]; ctx: C } | undefined {
  return projectionSourceAggregate(p, host, contexts);
}

/** The rows a read of projection `p` (hosted in `host`) goes through: a
 *  folded projection's own rows, the `from` source aggregate, and every
 *  joined aggregate. */
export function projectionReadTargets<C extends Ctx>(
  p: ProjectionIR,
  host: C,
  contexts: readonly C[],
): RowScopeTarget[] {
  const out: RowScopeTarget[] = [];
  if (isMaterializedProjection(p)) {
    out.push({ kind: "projectionRows", context: host.name, projection: p.name });
  }
  const source = projectionSourceTarget(p, host, contexts);
  if (source) out.push(aggregate(source.ctx.name, source.agg.name, "read", "projectionSource"));
  for (const j of p.query?.joins ?? []) {
    const home = homeOf(j.aggregate, host, contexts);
    if (home) out.push(aggregate(home.name, j.aggregate, "read", "projectionJoin"));
  }
  return out;
}

/** A workflow's instance rows. */
export function workflowInstanceTarget(context: string, workflow: string): RowScopeTarget {
  return { kind: "workflowInstance", context, workflow };
}

/** The aggregates a handler, workflow or reactor body reaches through a
 *  repository, in `reposNeeded` order. */
export function bodyTargets<C extends Ctx>(
  host: C,
  contexts: readonly C[],
  bodies: readonly (readonly WorkflowStmtIR[])[],
  saves: readonly { repoName: string; aggName: string }[] = [],
): RowScopeTarget[] {
  return reposNeeded(bodies, saves).flatMap((r) => {
    const home = homeOf(r.aggName, host, contexts);
    return home ? [aggregate(home.name, r.aggName, "read", "body")] : [];
  });
}

/** The aggregates a file download is read through: every hosted aggregate
 *  holding a `File` field. */
export function fileHolderTargets(contexts: readonly Ctx[]): RowScopeTarget[] {
  return contexts.flatMap((c) =>
    c.aggregates
      .filter((a) => !a.isAbstract && aggregateHasFileField(a))
      .map((a) => aggregate(c.name, a.name, "read", "fileHolder")),
  );
}

/** The context declaring aggregate `name`: `host` first, then the others. */
function homeOf<C extends Ctx>(name: string, host: C, contexts: readonly C[]): C | undefined {
  const declares = (c: C) => c.aggregates.some((a: AggregateIR) => a.name === name);
  return declares(host) ? host : contexts.find(declares);
}

/** The query-time projections whose read goes through `ctx`'s aggregate
 *  `aggName`: every projection of a hosted context (`ctx` first, then
 *  `contexts`) whose `from` source is that aggregate, declared in `ctx`. */
export function queryProjectionsSourcedFrom<
  C extends Pick<BoundedContextIR, "name" | "projections">,
>(aggName: string, ctx: C, contexts: readonly C[]): ProjectionIR[] {
  const hosts = contexts.includes(ctx) ? contexts : [ctx, ...contexts];
  return hosts.flatMap((host) =>
    (host.projections ?? []).filter(
      (p) =>
        isQueryTimeProjection(p) &&
        p.query?.source === aggName &&
        projectionSourceContext(p, host, contexts) === ctx,
    ),
  );
}

/** The source aggregate of `p` among `pool`, for a reader whose pool already
 *  holds the source's home declarations: undefined for a workflow /
 *  projection source or no source. */
export function projectionSourceIn<A extends Pick<AggregateIR, "name">>(
  p: ProjectionIR,
  pool: readonly A[],
): A | undefined {
  const q = p.query;
  if (!q?.source || q.sourceKind !== "aggregate") return undefined;
  return pool.find((a) => a.name === q.source);
}
