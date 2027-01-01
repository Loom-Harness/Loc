// Cross-context reads: where another context's rows live, and what a read of
// them must apply.
//
// A projection may read an aggregate of its own context, or of a SIBLING
// context (same subdomain).  Every source it reads — the `from` aggregate and
// each `join` — belongs to the context that DECLARES it, and a read of it
// carries that producer's policy: its read gate, its row scope (tenant floor,
// row rules, capability filters) and its masks.  Two facts decide this once:
//
//   - `sameStorage(deployable)`: which of a deployable's hosted contexts keep
//     their state on the same `storage`.  Co-location decides how a sibling's
//     rows are reached: one SQL query when they share a storage, a read port
//     when they do not, the producer's API when another deployable hosts it.
//   - `gatheredRead(projection)`: each source and join of a projection, with
//     its home context, its relation to the reader, the generated form, and the
//     producer's gate, scope and masks.
//
// No reader decides co-location or a source's home context itself, and none
// applies another context's gate, scope or masks by its own lookup
// (`test/system/gathered-read-census.test.ts`).

import type {
  AggregateIR,
  BoundedContextIR,
  DataSourceIR,
  DeployableIR,
  ExprIR,
  ProjectionIR,
  SystemIR,
} from "../types/loom-ir.js";
import { DATABASE_RESOURCE_KINDS } from "../util/databases.js";
import { homeOf } from "../util/home-of.js";
import { rowReads } from "../util/join-read.js";
import { byIdReadGate } from "./gate-ladder.js";
import { type ReadMask, readMasks } from "./mask-points.js";
import { type ReadScope, rowScopeRestrictions } from "./row-scope.js";

type Ctx = Pick<BoundedContextIR, "name" | "aggregates">;

/** One storage and the hosted contexts that keep their state on it. */
export interface StorageGroup {
  storage: string;
  contexts: string[];
}

/** The `state` resource that keeps context `ctx`'s state in deployable `dep`:
 *  one of the deployable's own bindings. */
export function stateBinding(
  dep: Pick<DeployableIR, "dataSourceNames">,
  sys: Pick<SystemIR, "dataSources">,
  ctx: string,
): DataSourceIR | undefined {
  return sys.dataSources.find(
    (d) => d.contextName === ctx && d.kind === "state" && dep.dataSourceNames.includes(d.name),
  );
}

/** The deployable's hosted contexts grouped by the storage their state
 *  binding names, in hosting order.  A context with no state binding in the
 *  deployable is in no group. */
export function sameStorage(
  dep: Pick<DeployableIR, "contextNames" | "dataSourceNames">,
  sys: Pick<SystemIR, "dataSources">,
): StorageGroup[] {
  const groups = new Map<string, string[]>();
  for (const ctx of dep.contextNames) {
    const storage = stateBinding(dep, sys, ctx)?.storageName;
    if (storage === undefined) continue;
    const g = groups.get(storage);
    if (g) g.push(ctx);
    else groups.set(storage, [ctx]);
  }
  return [...groups].map(([storage, contexts]) => ({ storage, contexts }));
}

/** Whether contexts `a` and `b` keep their state on the same storage in `dep`;
 *  undefined when either has no state binding there. */
export function sharesStorage(
  dep: Pick<DeployableIR, "dataSourceNames">,
  sys: Pick<SystemIR, "dataSources">,
  a: string,
  b: string,
): boolean | undefined {
  const sa = stateBinding(dep, sys, a)?.storageName;
  const sb = stateBinding(dep, sys, b)?.storageName;
  if (sa === undefined || sb === undefined) return undefined;
  return sa === sb;
}

/** The storage of the database hosted context `ctx` lives in (`contextDatabase`): its
 *  `state` binding's, else, for one that keeps only an event log, the deployable's
 *  first.  Undefined when the deployable binds neither for it. */
function homeStorage(
  dep: Pick<DeployableIR, "dataSourceNames">,
  sys: Pick<SystemIR, "dataSources">,
  ctx: string,
): string | undefined {
  const state = stateBinding(dep, sys, ctx);
  if (state) return state.storageName;
  const bound = dep.dataSourceNames.flatMap((name) => {
    const d = sys.dataSources.find((x) => x.name === name);
    return d && DATABASE_RESOURCE_KINDS.has(d.kind) ? [d] : [];
  });
  return bound.some((d) => d.contextName === ctx) ? bound[0]!.storageName : undefined;
}

/** Whether hosted contexts `a` and `b` live in the same database of `dep`, an event
 *  log's context included; undefined when `dep` keeps nothing of either. */
export function sharesDatabase(
  dep: Pick<DeployableIR, "dataSourceNames">,
  sys: Pick<SystemIR, "dataSources">,
  a: string,
  b: string,
): boolean | undefined {
  const sa = homeStorage(dep, sys, a);
  const sb = homeStorage(dep, sys, b);
  if (sa === undefined || sb === undefined) return undefined;
  return sa === sb;
}

/** How the reading context stands to the context declaring a source. */
export type ReadRelation = "own" | "sibling" | "otherSubdomain";

/** How the generated code reaches a source's rows: one SQL query over a shared
 *  storage, the producer's read port (`src/ir/plan/read-port.ts`) within one
 *  deployable, or the producer's API from another deployable. */
export type ReadForm = "sql" | "readPort" | "api";

/** One aggregate a projection reads, with what a read of it must apply. */
export interface GatheredSource {
  /** `from` (the source) or `join`. */
  role: "from" | "join";
  /** The join's alias; the source's alias when declared. */
  alias?: string;
  /** The context declaring the aggregate. */
  context: string;
  aggregate: AggregateIR;
  relation: ReadRelation;
  /** Undefined when the deployment is not known to the caller. */
  form?: ReadForm;
  /** The producer's by-id read gate (`policy { read X requires … }`, or the
   *  deny literal under `denyByDefault`); undefined when ungated. */
  gate?: ExprIR;
  /** The producer's row scope: TPH discriminator, then every filter. */
  scope: ReadScope;
  /** The producer's members a read redacts (`mask unless`), whether or not
   *  its response record carries them: a projection reads the row itself. */
  masks: ReadMask[];
}

/** Where a read is gathered from: every context in the system with its
 *  subdomain, and optionally the deployment the reader is generated into. */
export interface GatherScope<C extends Ctx = BoundedContextIR> {
  contexts: readonly C[];
  /** Subdomain of each context, by context name. */
  subdomainOf?: (ctx: string) => string | undefined;
  deployment?: {
    sys: Pick<SystemIR, "dataSources">;
    dep: Pick<DeployableIR, "contextNames" | "dataSourceNames">;
  };
}

/** Every aggregate projection `p` (hosted in `host`) reads — its `from`
 *  aggregate, then each `join` in declared order — resolved to its declaring
 *  context, with that producer's gate, scope and masks.  A workflow or
 *  projection source is not an aggregate read and is not listed. */
export function gatheredRead<C extends BoundedContextIR>(
  p: ProjectionIR,
  host: C,
  scope: GatherScope<C>,
): GatheredSource[] {
  const q = p.query;
  if (!q) return [];
  const out: GatheredSource[] = [];
  const add = (
    role: GatheredSource["role"],
    ctx: C | undefined,
    aggName: string,
    alias?: string,
  ) => {
    const agg = ctx?.aggregates.find((a) => a.name === aggName);
    if (!ctx || !agg) return;
    const gate = byIdReadGate(agg, ctx);
    const form = formOf(host.name, ctx.name, scope);
    out.push({
      role,
      ...(alias !== undefined ? { alias } : {}),
      context: ctx.name,
      aggregate: agg,
      relation: relationOf(host.name, ctx.name, scope),
      ...(form ? { form } : {}),
      ...(gate ? { gate } : {}),
      scope: rowScopeRestrictions(agg, ctx.aggregates),
      masks: readMasks(agg),
    });
  };
  if (q.source && q.sourceKind !== "workflow" && q.sourceKind !== "projection") {
    const home = q.sourceContext ?? host.name;
    const ctx = home === host.name ? host : scope.contexts.find((c) => c.name === home);
    add("from", ctx, q.source, q.sourceAlias);
  }
  for (const j of q.joins) add("join", homeOf(j, host, scope.contexts), j.aggregate, j.alias);
  return out;
}

function relationOf(reader: string, producer: string, scope: GatherScope<Ctx>): ReadRelation {
  if (reader === producer) return "own";
  const sub = scope.subdomainOf;
  if (!sub) return "sibling";
  const r = sub(reader);
  return r !== undefined && r === sub(producer) ? "sibling" : "otherSubdomain";
}

function formOf(reader: string, producer: string, scope: GatherScope<Ctx>): ReadForm | undefined {
  const d = scope.deployment;
  if (!d) return undefined;
  if (reader === producer) return "sql";
  if (!d.dep.contextNames.includes(producer)) return "api";
  const shares = sharesStorage(d.dep, d.sys, reader, producer);
  // A context that keeps no state of its own (projections only) has no binding
  // and lives in the deployable's first database; the port is right wherever the
  // producer lives, and one database needs none.
  if (shares === undefined) return keepsSeveralStorages(d) ? "readPort" : "sql";
  return shares ? "sql" : "readPort";
}

/** Whether the deployable's contexts keep their state on more than one
 *  storage. */
function keepsSeveralStorages(d: NonNullable<GatherScope["deployment"]>): boolean {
  return sameStorage(d.dep, d.sys).length > 1;
}

/** What a reader renders on one source it reads: the producer's read
 *  contract.
 *
 *  - `gate`: the producer's by-id read gate, on a source of ANOTHER context.
 *    A refused caller reads none of the source's rows: a joined source's
 *    fields come back empty (`null`) on every row, and a `from` source has no
 *    rows.  A source of the reader's own context is read under the
 *    projection's own `requires`, so it carries no gate here.
 *  - `masks`: the producer's `mask unless` fields, wherever the source lives.
 *    A row field computed from one is `null` to a caller the predicate refuses
 *    (`ProjectionQueryIR.rowMasks`).
 *
 *  The row scope is the producer's own repository read (`GatheredSource.scope`),
 *  which a reader reaches by reading through it. */
export interface ProducerReadContract {
  gate?: ExprIR;
  masks: ReadMask[];
}

export function producerReadContract(s: GatheredSource): ProducerReadContract {
  return {
    ...(s.gate && s.relation !== "own" ? { gate: s.gate } : {}),
    masks: s.masks,
  };
}

/** True when a reader of `s` must render something beyond its plain read:
 *  a producer gate or a mask. */
export function appliesProducerPolicy(s: GatheredSource): boolean {
  const c = producerReadContract(s);
  return c.gate !== undefined || c.masks.length > 0;
}

/** One member a reader takes off a joined row. */
export interface JoinedMember {
  name: string;
  /** A `function` of the aggregate, read by calling it. */
  call: boolean;
}

/** What projection `p` reads off the row it joins as `alias`, in its `select`s and in the
 *  reference of a later join that follows this one: the members, and whether it hands the
 *  row itself on (`Peek.name(a)`), which reads whatever the taker does. */
export function joinedMembers(
  p: ProjectionIR,
  alias: string,
): { members: JoinedMember[]; whole: boolean } {
  const joins = p.query?.joins ?? [];
  const aliases = new Set(joins.map((j) => j.alias));
  const reads = [...(p.query?.selects ?? []).map((s) => s.expr), ...joins.map((j) => j.idRef)]
    .flatMap((e) => rowReads(e, aliases))
    .filter((r) => r.alias === alias);
  const members = reads.flatMap(({ member, call }) =>
    member === undefined ? [] : [[`${member}${call ? "()" : ""}`, { name: member, call }] as const],
  );
  return {
    members: [...new Map(members).values()],
    whole: reads.some((r) => r.member === undefined),
  };
}

/** The subdomain lookup over `sys`, for `GatherScope.subdomainOf`. */
export function subdomainLookup(
  sys: Pick<SystemIR, "subdomains">,
): (ctx: string) => string | undefined {
  const by = new Map<string, string>();
  for (const sd of sys.subdomains) for (const c of sd.contexts) by.set(c.name, sd.name);
  return (ctx) => by.get(ctx);
}
