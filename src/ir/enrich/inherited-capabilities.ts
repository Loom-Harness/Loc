// Phase ⑥ — a concrete aggregate inherits its abstract bases' capabilities
// (D-INHERITED-CAPABILITIES).
//
// `Car extends Vehicle` where `Vehicle is softDeletable`: a `Car` IS a
// `Vehicle`, so the base's capability filters, its bare `filter` declarations,
// its stamps, its capability tags and its `crossTenant` stance apply to every
// concrete.  Lowering records them only on the declaring aggregate (it reads
// `agg.members`), so this pass copies them down the `extends` chain once —
// every backend then reads the merged `contextFilters` / `contextFilterRefs` /
// `contextFilterOrigins` / `contextStamps` / `capabilities` and needs no
// inheritance logic of its own, and the `ignoring <baseCap>` validator and the
// tenancy stance checks resolve against the same merged set.  Filters and
// stamps travel together: a tenant filter without the stamp that fills the
// column would hide every row the concrete creates.
//
// Order: the ancestors' filters come FIRST (root-most first), then the
// concrete's own.  `inheritedFilterCount` (`src/ir/util/inheritance.ts`) relies
// on that prefix to tell a backend which entries an ancestor hosts — EF Core
// under TPH registers the root's filters once on the root entity type, not per
// concrete.
//
// A concrete that re-applies a capability its base already applies (both say
// `is tenantOwned`) contributes that capability's filter once: the
// inherited entry wins and the concrete's own copy is dropped, so the filter is
// not applied twice and the prefix invariant above holds.  Stamps carry no
// capability origin, so they dedupe per assignment: an own assignment to a
// field the inherited rules already stamp on the same event is dropped.
// Save-time preconditions travel the same way (a concrete's UPDATE / DELETE is
// its base's), deduped by capability origin like the filters; so do observers.

import { snapshotTypeName } from "../../util/snapshot-names.js";
import type {
  AggregateIR,
  ContextStampIR,
  ExprIR,
  SavePreconditionIR,
  StmtIR,
} from "../types/loom-ir.js";
import { type LoweredAggregateIR, loweredAggregate } from "../types/lowered.js";
import { mapExprChildren, mapStmtChildExprs } from "../util/walk.js";

type FilterEntry = {
  predicate: ExprIR;
  ref: { name: string; args: ExprIR[] } | undefined;
  origin: string | undefined;
};

function filterEntries(a: AggregateIR): FilterEntry[] {
  return loweredAggregate(a).contextFilters.map((predicate, i) => ({
    predicate,
    ref: loweredAggregate(a).contextFilterRefs[i],
    origin: loweredAggregate(a).contextFilterOrigins[i],
  }));
}

function mergeStamps(
  inherited: readonly ContextStampIR[],
  own: readonly ContextStampIR[],
): ContextStampIR[] {
  const stamped = new Set(
    inherited.flatMap((r) => r.assignments.map((x) => `${r.event}:${x.field}`)),
  );
  const ownKept = own
    .map((r) => ({
      ...r,
      assignments: r.assignments.filter((x) => !stamped.has(`${r.event}:${x.field}`)),
    }))
    .filter((r) => r.assignments.length > 0);
  return [...inherited, ...ownKept];
}

function mergeSavePreconditions(
  inherited: readonly SavePreconditionIR[],
  own: readonly SavePreconditionIR[],
): SavePreconditionIR[] {
  const caps = new Set(inherited.map((p) => p.capabilityOrigin).filter((o) => o != null));
  return [
    ...inherited,
    ...own.filter((p) => p.capabilityOrigin == null || !caps.has(p.capabilityOrigin)),
  ];
}

/** `e` read on a row of `to`: `typeName(…)` and `snapshot(…)` of a `from` row are the
 *  concrete's own. */
function naming(e: ExprIR, from: string, to: string): ExprIR {
  if (e.kind === "literal") return e.typeNameOf && e.value === from ? { ...e, value: to } : e;
  const own = mapExprChildren(e, (c) => naming(c, from, to));
  return own.kind === "call" && own.stdlibSnapshot?.aggregate === from
    ? {
        ...own,
        stdlibSnapshot: { ...own.stdlibSnapshot, aggregate: to },
        ...(own.resultType?.kind === "entity" && own.resultType.name === snapshotTypeName(from)
          ? { resultType: { ...own.resultType, name: snapshotTypeName(to) } }
          : {}),
      }
    : own;
}

/** The observers of `host`: the inherited ones, made about its own rows, then its
 *  own. */
function mergeObservers<O extends { capabilityOrigin?: string; guard?: ExprIR; body: StmtIR[] }>(
  inherited: readonly O[],
  own: readonly O[],
  base: string,
  host: string,
): O[] {
  const caps = new Set(inherited.map((o) => o.capabilityOrigin).filter((o) => o != null));
  const rebound = (e: ExprIR): ExprIR => naming(e, base, host);
  return [
    ...inherited.map((o) => ({
      ...o,
      ...(o.guard ? { guard: rebound(o.guard) } : {}),
      body: o.body.map((s) => mapStmtChildExprs(s, rebound)),
    })),
    ...own.filter((o) => o.capabilityOrigin == null || !caps.has(o.capabilityOrigin)),
  ];
}

/** Copy every abstract ancestor's filters, stamps, save-time preconditions,
 *  capability tags and
 *  `crossTenant` stance onto each
 *  aggregate that `extends` it, resolved within one context's aggregate list.
 *  Aggregates with no ancestor carrying any of them are returned unchanged (same
 *  object), so a model without inherited restrictions is byte-identical. */
export function inheritBaseCapabilities(aggs: readonly AggregateIR[]): AggregateIR[] {
  const byName = new Map(aggs.map((a) => [a.name, a] as const));
  const merged = new Map<string, AggregateIR>();
  const resolve = (a: AggregateIR, seen: Set<string>): AggregateIR => {
    const done = merged.get(a.name);
    if (done) return done;
    const baseIr = a.extendsAggregate ? byName.get(a.extendsAggregate) : undefined;
    // `seen` keeps a malformed `extends` cycle finite; the language-side cycle
    // validator rejects those upstream.
    if (!baseIr || seen.has(a.name)) {
      merged.set(a.name, a);
      return a;
    }
    seen.add(a.name);
    const base = resolve(baseIr, seen);
    const inherited = filterEntries(base);
    const baseCaps = base.capabilities ?? [];
    const baseStamps = base.contextStamps ?? [];
    const basePreconditions = loweredAggregate(base).savePreconditions;
    const baseObservers = loweredAggregate(base).observers ?? [];
    const baseReadObservers = base.readObservers ?? [];
    if (
      inherited.length === 0 &&
      baseCaps.length === 0 &&
      baseStamps.length === 0 &&
      basePreconditions.length === 0 &&
      baseObservers.length === 0 &&
      baseReadObservers.length === 0
    ) {
      merged.set(a.name, a);
      return a;
    }
    const inheritedOrigins = new Set(inherited.map((f) => f.origin).filter((o) => o != null));
    const own = filterEntries(a).filter((f) => f.origin == null || !inheritedOrigins.has(f.origin));
    const filters = [...inherited, ...own];
    const caps = [...new Set([...baseCaps, ...(a.capabilities ?? [])])].sort();
    const stamps = mergeStamps(baseStamps, a.contextStamps ?? []);
    const out: LoweredAggregateIR = {
      ...a,
      contextFilters: filters.map((f) => f.predicate),
      contextFilterRefs: filters.map((f) => f.ref),
      contextFilterOrigins: filters.map((f) => f.origin),
      contextStamps: stamps,
      savePreconditions: mergeSavePreconditions(
        basePreconditions,
        loweredAggregate(a).savePreconditions,
      ),
      ...(baseObservers.length + (loweredAggregate(a).observers ?? []).length > 0
        ? {
            observers: mergeObservers(
              baseObservers,
              loweredAggregate(a).observers ?? [],
              base.name,
              a.name,
            ),
          }
        : {}),
      ...(baseReadObservers.length + (a.readObservers ?? []).length > 0
        ? {
            readObservers: mergeObservers(
              baseReadObservers,
              a.readObservers ?? [],
              base.name,
              a.name,
            ),
          }
        : {}),
      capabilities: caps,
    };
    merged.set(a.name, out);
    return out;
  };
  return aggs.map((a) => resolve(a, new Set<string>()));
}
