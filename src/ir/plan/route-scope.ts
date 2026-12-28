// The rows an entry reads or writes, each named as the `rowScope(target,
// access)` it goes through.
//
// Every entry on `entrySurface` carries these as `rowScopes`, and every entry
// kind states in `ENTRY_KINDS` whether it always names one (`always`), names
// the rows its body reaches (`body`), or reads no rows (`none`).  So an
// entry kind cannot be added without a row-scope stance, and a reader of an
// entry's rows takes the target from here instead of working it out from the
// route: `test/system/route-scope-census.test.ts` holds both.
//
// A target is the aggregate whose `rowScope` the read or write applies, a
// workflow's instance rows (scoped by the floor and the workflow's instance
// gate), or a folded projection's own rows (scoped by its fold tenancy).

import {
  STREAM_TENANT_METADATA,
  type StreamTenantMetadataField,
} from "../enrich/stream-tenancy.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ProjectionIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection, isQueryTimeProjection } from "../types/projection.js";
import { type FileHolderContext, holdsFiles } from "../util/file-field.js";
import { projectionSourceAggregate, projectionSourceContext } from "../util/projection-source.js";
import type { RowAccess } from "../util/row-scope.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { homeOf } from "./declaration-home.js";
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
type BodyCtx = Ctx & Pick<BoundedContextIR, "projections" | "workflows">;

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

/** The rows a read of projection `p` (hosted in `host`) goes through: a
 *  folded projection's own rows, the rows of its `from` source (an aggregate,
 *  another projection or a workflow), and every joined aggregate. */
export function projectionReadTargets<C extends Ctx>(
  p: ProjectionIR,
  host: C,
  contexts: readonly C[],
): RowScopeTarget[] {
  const out: RowScopeTarget[] = [];
  if (isMaterializedProjection(p)) {
    out.push({ kind: "projectionRows", context: host.name, projection: p.name });
  }
  const source = projectionSourceAggregate(p, host, contexts);
  if (source) out.push(aggregate(source.ctx.name, source.agg.name, "read", "projectionSource"));
  const home = projectionSourceContext(p, host, contexts)?.name;
  if (home !== undefined && p.query?.source !== undefined) {
    if (p.query.sourceKind === "projection") {
      out.push({ kind: "projectionRows", context: home, projection: p.query.source });
    } else if (p.query.sourceKind === "workflow") {
      out.push(workflowInstanceTarget(home, p.query.source));
    }
  }
  for (const j of p.query?.joins ?? []) {
    const home = homeOf(j, host, contexts);
    if (home?.aggregates.some((a) => a.name === j.aggregate))
      out.push(aggregate(home.name, j.aggregate, "read", "projectionJoin"));
  }
  return out;
}

/** A workflow's instance rows. */
export function workflowInstanceTarget(context: string, workflow: string): RowScopeTarget {
  return { kind: "workflowInstance", context, workflow };
}

/** The stored tenant of an instance a tenant-less frame started (a shared event,
 *  a timer tick). */
export const INSTANCE_NO_TENANT = "";
/** The stored tenant of a row written before the column existed, whose tenant
 *  cannot be derived.  It is not tenant-less: nobody reads it. */
export const INSTANCE_UNKNOWN_TENANT = "?";

export interface WorkflowInstanceRowScope extends StreamTenantMetadataField {
  /** The header gate reads token permissions alone, so a caller it admits
   *  also reads the tenant-less instances. */
  readonly tenantlessReadable: boolean;
}

/** The row scope of a workflow's instance rows, or undefined when they are not
 *  tenant-scoped.
 *
 *  An instance is keyed by (tenant, correlation key).  A row carries the tenant of
 *  what started it, the starter's for a command `create` and the event's for an
 *  event trigger, or {@link INSTANCE_NO_TENANT}.  A read admits the caller's own
 *  tenant's rows, and the tenant-less ones when `tenantlessReadable`; no rung is
 *  written on a workflow, so nothing else reaches a row.  The header gate is the
 *  entry's ladder. */
export function workflowInstanceRowScope(
  wf: Pick<WorkflowIR, "instanceTenancy">,
): WorkflowInstanceRowScope | undefined {
  return wf.instanceTenancy ? { ...STREAM_TENANT_METADATA[0], ...wf.instanceTenancy } : undefined;
}

/** The rows a handler, workflow or reactor body reaches: the aggregates it
 *  reaches through a repository, in `reposNeeded` order, then the rows of every
 *  projection and every workflow's instances it reads, in reading order. */
export function bodyTargets<C extends BodyCtx>(
  host: C,
  contexts: readonly C[],
  bodies: readonly (readonly WorkflowStmtIR[])[],
  saves: readonly { repoName: string; aggName: string }[] = [],
): RowScopeTarget[] {
  const out = reposNeeded(bodies, saves).flatMap((r) => {
    return host.aggregates.some((a) => a.name === r.aggName)
      ? [aggregate(host.name, r.aggName, "read", "body")]
      : [];
  });
  const hosts = [host, ...contexts.filter((c) => c !== host)];
  const read = new Set<string>();
  const once = (key: string, targets: () => RowScopeTarget[]): void => {
    if (read.has(key)) return;
    read.add(key);
    out.push(...targets());
  };
  for (const top of bodies.flat()) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "projection-let") {
        once(`projection ${s.projectionName}`, () => {
          for (const c of hosts) {
            const p = (c.projections ?? []).find((x) => x.name === s.projectionName);
            if (p) return projectionReadTargets(p, c, contexts);
          }
          return [];
        });
      } else if (s.kind === "instance-let") {
        once(`workflow ${s.workflowName}`, () => {
          const home = hosts.find((c) => c.workflows.some((w) => w.name === s.workflowName));
          return home ? [workflowInstanceTarget(home.name, s.workflowName)] : [];
        });
      }
    });
  }
  return out;
}

/** The aggregates a file download is read through: every hosted aggregate
 *  holding a `File` field. */
export function fileHolderTargets(
  contexts: readonly (Ctx & FileHolderContext)[],
): RowScopeTarget[] {
  return contexts.flatMap((c) =>
    c.aggregates
      .filter((a) => !a.isAbstract && holdsFiles(a, c))
      .map((a) => aggregate(c.name, a.name, "read", "fileHolder")),
  );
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
