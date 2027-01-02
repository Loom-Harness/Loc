// Write-time reference admission (docs/tenancy.md → "Reference admission").
//
// A reference a write persists — an `X id` field of an aggregate or of one of
// its contained parts, however the value arrived (a create or update body, an
// operation parameter, a workflow or handler parameter) — resolves in the
// target's scope, decided here once from the target's tenancy stance:
//
//   - a `tenantOwned` target resolves in the tenant of the row being written
//     (the caller's operating tenant, for a row the caller creates);
//   - the tenancy registry is global: a registry id names a tenant, and a row
//     legitimately names tenants other than its own (a share's grantee, a
//     memo's reader), so the plain foreign key decides;
//   - a `crossTenant` target, or any target outside a tenancy, is global
//     too;
//   - a target with no tenant whose `policy` levels narrow who reads it
//     (`AggregateIR.reachSlot`) resolves among the rows the writer may read,
//     so a refusal does not tell apart a hidden row and a missing one;
//   - a base type resolves as its subtypes do: it names one of their rows
//     (`referencedRows`), and the save asks each one's scope;
//   - a target with no table beside the row (another context's aggregate)
//     cannot be resolved by the context alone, which `loom.ref-scope-unresolvable`
//     reports when that target is tenant-scoped.
//
// The `X id` may sit in a value object the row stores, at any depth.  It is a
// reference of the row like one the row declares, and its `path` names the
// members down to it; `storedReference` says which column holds it.
//
// A reference into ANOTHER context is checked on save wherever the deployable
// reaches the producer's rows, which is wherever it hosts the producer's
// context (`foreignReferences`).  The check is the producer's ordinary by-id
// read as the caller: its read gate, then its row scope.  A row the caller
// could not read is refused exactly like a missing one.  On the writer's
// storage the save probes the producer's table itself; on another storage it
// asks the producer's read port (`src/ir/plan/read-port.ts`).  A target another
// deployable hosts cannot be checked: a strict model refuses it.
//
// Every backend renders the same step from this fact: before the row is
// written, each `row-tenant` reference is probed against
// its target under the TARGET's read scope — the restriction every read of
// that target already applies (the `tenantOwned` floor on the operating tenant,
// and any row rules, shares or `deny` it carries).  A
// reference that does not resolve is refused exactly as a reference to a row
// that does not exist (the dangling-reference refusal), so the refusal tells a
// caller nothing about rows outside its scope.
//
// The check is about what a write SUPPLIES: a value the stored aggregate
// already holds in the same field is not probed again, so a row stays writable
// for a caller who cannot, or can no longer, read what it points at.  The node
// save renders this; a frozen backend probes every reference on every save,
// which refuses more and admits nothing more.
//
// The scope follows the ROW, not the principal: a reference is admitted when
// it lives where the row lives.  That is the locality rule
// (D-TENANCY-FLAT §7) made checkable, and it holds for a system-principal
// write (a reactor, a timer) as much as for a request.

import { foldTenancyFor } from "../enrich/fold-tenancy.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ContainmentIR,
  DeclaredSystemIR,
  DeployableIR,
  ExprIR,
  FromContext,
  StmtIR,
  SystemIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { type LoweredAggregateIR, loweredAggregate } from "../types/lowered.js";
import { eachContextBody } from "../util/bodies.js";
import { canonicalCreate } from "../util/canonical-lifecycle.js";
import { isTphConcrete, rootBaseOf, tphConcretesOf } from "../util/inheritance.js";
import { type AnyTypeScope, findValueObjectInScope } from "../util/reachable-types.js";
import { tenanciesServedBy } from "../util/tenancy-view.js";
import { tenantField } from "../util/tenant-field.js";
import { hasTenantOwned } from "../util/tenant-stance.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../util/value-collections.js";
import { walkStmtsDeep, workflowEmits } from "../util/walk.js";
import { aggregateAt } from "./declaration-home.js";
import { foldedEventNames } from "./event-log.js";
import { byIdReadGate } from "./gate-ladder.js";
import { sharesDatabase } from "./gathered-read.js";
import { observersOf } from "./observers.js";
import { raisedBy } from "./row-ruled-events.js";
import { voLeaves } from "./value-object-columns.js";

/** Where a persisted reference must resolve. */
export type RefScope =
  /** The target is `tenantOwned`: it resolves only among the rows of the
   *  writing row's tenant.  Or it has no tenant and level rules narrow its
   *  reads: it resolves only among the rows the writer may read. */
  | "row-tenant"
  /** No tenant constraint: the foreign key admits every existing row
   *  (narrowed to the subtype by `subtypeReferences`). */
  | "global"
  /** The target has no table beside the row, so no write-time check is
   *  possible. */
  | "unresolvable";

/** One member on the way from a row to an id it stores: a field of the row, then
 *  the members of the value objects below it.  The last one is the `X id`. */
export interface ReferenceStep {
  readonly name: string;
  /** The member is a list. */
  readonly collection: boolean;
  /** The member can be absent. */
  readonly optional: boolean;
}

/** One persisted reference column and the scope it resolves in. */
export interface ScopedReference {
  /** The contained part declaring the field; `undefined` for the aggregate's
   *  own field. */
  part?: string;
  /** The containment chain from the root to the part; empty for a root
   *  field. */
  via: ContainStep[];
  /** The members from the row down to the id: one for a field that is the
   *  reference, more for one inside a value object. */
  path: readonly ReferenceStep[];
  /** The referenced aggregate. */
  target: string;
  /** The context declaring the target, where that is not the writer's own. */
  targetContext?: string;
  /** A list is on the path, so the row can name several: each resolves in the
   *  scope. */
  collection: boolean;
  /** A member on the path can be absent: an absent reference is admitted. */
  optional: boolean;
  /** Declared `unchecked`: stored as given, so its scope is `global` (no
   *  probe) whatever the target's tenancy. */
  unchecked: boolean;
  scope: RefScope;
}

/** The reference as its author reads it: `party`, `terms.party`. */
export const referencePath = (r: Pick<ScopedReference, "path">): string =>
  r.path.map((s) => s.name).join(".");

/** The field of the row that is, or holds, the reference. */
export const rowFieldOf = (r: Pick<ScopedReference, "path">): string => r.path[0]!.name;

/** Whether a value object of the row holds the reference. */
export const inValueObject = (r: Pick<ScopedReference, "path">): boolean => r.path.length > 1;

type Stance = Pick<
  LoweredAggregateIR,
  "name" | "capabilities" | "contextFilterOrigins" | "reachSlot"
>;

/** The concrete aggregates whose row a reference to `target` can name (`pool`: the
 *  aggregates of its context): `target`, or for a base each one below it that shares
 *  its table, which is where the foreign key points.  Every question about a
 *  reference's target asks these: what a subtype adds is not on its base. */
export function referencedRows<A extends AggregateIR>(target: A, pool: readonly A[]): A[] {
  return target.isAbstract ? (tphConcretesOf(target, pool) as A[]) : [target];
}

/** The scope a reference to one of `rows` (`referencedRows`) resolves in: a `tenantOwned`
 *  one resolves in the row's tenant when its table lives beside the row (`hosted`), and
 *  is unresolvable otherwise.  With no rows nothing can be resolved: the model is refused
 *  (`checkInheritance`), and the answer is never the foreign key's. */
export function refScopeOf(rows: readonly Stance[], hosted: boolean): RefScope {
  if (rows.length === 0) return "unresolvable";
  if (!rows.some((r) => hasTenantOwned(r) || r.reachSlot !== undefined)) return "global";
  return hosted ? "row-tenant" : "unresolvable";
}

/** Is a reference to `target`, an aggregate of `home`, checked under its read scope? */
const isScoped = (target: AggregateIR, home: Pick<BoundedContextIR, "aggregates">): boolean =>
  refScopeOf(referencedRows(target, home.aggregates).map(loweredAggregate), true) === "row-tenant";

/** One containment step from the aggregate root down to a part. */
export interface ContainStep {
  /** The containment's member name on its owner. */
  contain: string;
  collection: boolean;
  optional: boolean;
}

/** What stores the references: an aggregate, or a state row or a stored event,
 *  which have fields and no parts. */
export type ReferenceHolder = Pick<
  AggregateIR,
  "name" | "fields" | "parts" | "contains" | "capabilities"
>;

/** The context a record's references are read in: its aggregates, whose tables
 *  live beside the record, and the value objects its fields can name. */
export type ReferenceScope = Pick<BoundedContextIR, "name" | "aggregates"> & AnyTypeScope;

/** Every persisted `X id` of `agg` (its own fields, then each contained part's,
 *  depth first; of a value object, the ids it holds), with the scope it resolves
 *  in.  The field `tenantOwned` declares is none: no caller names it, and no save
 *  looks the tenant up.  `elsewhere` resolves a target outside `ctx` (the rest of
 *  the system), so a tenant-scoped target there reads as `unresolvable` rather
 *  than `global`. */
export function scopedReferences(
  agg: ReferenceHolder,
  ctx: ReferenceScope,
  elsewhere: (
    ref: FromContext & { name: string },
  ) => { agg: AggregateIR; home: Pick<BoundedContextIR, "aggregates"> } | undefined = () =>
    undefined,
): ScopedReference[] {
  const byName = new Map(ctx.aggregates.map((a) => [a.name, a]));
  const parts = new Map(agg.parts.map((p) => [p.name, p]));
  const out: ScopedReference[] = [];
  const visit = (
    fields: readonly { name: string; type: TypeIR }[],
    via: ContainStep[],
    part?: string,
  ): void => {
    for (const { path, id, context } of namedIds(fields, ctx)) {
      const local = context === undefined ? byName.get(id.targetName) : undefined;
      const target = local
        ? { agg: local, home: ctx }
        : elsewhere({ name: id.targetName, context });
      const unchecked = id.unchecked === true;
      out.push({
        ...(part !== undefined ? { part } : {}),
        via,
        path,
        target: id.targetName,
        ...(context !== undefined ? { targetContext: context } : {}),
        collection: path.some((s) => s.collection),
        optional: path.some((s) => s.optional),
        unchecked,
        scope:
          target && !unchecked
            ? refScopeOf(
                referencedRows(target.agg, target.home.aggregates).map(loweredAggregate),
                local !== undefined,
              )
            : "global",
      });
    }
  };
  const descend = (
    contains: readonly ContainmentIR[],
    via: ContainStep[],
    seen: Set<string>,
  ): void => {
    for (const c of contains) {
      const part = parts.get(c.partName);
      if (!part || seen.has(part.name)) continue;
      const path = [...via, { contain: c.name, collection: c.collection, optional: c.optional }];
      visit(part.fields, path, part.name);
      descend(part.contains, path, new Set([...seen, part.name]));
    }
  };
  const tenant = tenantField(agg);
  visit(
    agg.fields.filter((f) => f !== tenant),
    [],
  );
  descend(agg.contains, [], new Set());
  return out;
}

/** The references of `agg` a write must probe before it persists the row:
 *  the `row-tenant` ones.  Empty for an aggregate whose
 *  every reference is global, so its emitted write path is unchanged. */
export function admittedReferences(agg: AggregateIR, ctx: ReferenceScope): ScopedReference[] {
  return scopedReferences(agg, ctx).filter((r) => r.scope === "row-tenant");
}

/** A reference that is a field of the row or part. */
export interface FieldReference extends ScopedReference {
  field: string;
}

/** The `admittedReferences` a frozen backend's save probes: those a field of the
 *  row or part is.  One inside a value object is refused for a frozen backend
 *  (`ref:valueObject@aggregate`), so no emitter meets it.  `pool`: the aggregates
 *  whose tables live beside `agg`'s. */
export function admittedFieldReferences(
  agg: AggregateIR,
  pool: readonly AggregateIR[],
): FieldReference[] {
  const isId = (f: { type: TypeIR }): boolean => bareMember(f.type).type.kind === "id";
  const plain: AggregateIR = {
    ...agg,
    fields: agg.fields.filter(isId),
    parts: agg.parts.map((p) => ({ ...p, fields: p.fields.filter(isId) })),
  };
  const ctx: ReferenceScope = { name: "", aggregates: [...pool], enums: [], valueObjects: [] };
  return admittedReferences(plain, ctx).map((r) => ({ ...r, field: rowFieldOf(r) }));
}

/** The references of `agg` a save checks because of the subtypes of the base they name,
 *  which carry the scope their base does not. */
export function baseReferences(agg: AggregateIR, ctx: ReferenceScope): ScopedReference[] {
  return admittedReferences(agg, ctx).filter((r) => {
    const target = ctx.aggregates.find((a) => a.name === r.target);
    return target?.isAbstract && refScopeOf([loweredAggregate(target)], true) === "global";
  });
}

/** The global references of `agg` no foreign key decides, so the save asks whether
 *  the row exists and is of the named type: a reference to a subtype, or to a base
 *  in the middle, whose table its siblings share; and one inside a list of value
 *  objects, whose child table holds no key to its target. */
export function unkeyedReferences(agg: AggregateIR, ctx: ReferenceScope): ScopedReference[] {
  const pool = [...ctx.aggregates];
  return scopedReferences(agg, ctx).filter((r) => {
    const target =
      r.targetContext === undefined ? pool.find((a) => a.name === r.target) : undefined;
    if (r.scope !== "global" || r.unchecked || target === undefined) return false;
    if (isTphConcrete(target, pool)) return true;
    if (referencedRows(target, pool).length === 0) return false;
    return rootBaseOf(target, pool) !== target || inValueList(r);
  });
}

/** Whether a list of value objects holds the reference: a child table of the row,
 *  whose id columns carry no foreign key. */
export const inValueList = (r: Pick<ScopedReference, "path">): boolean =>
  r.path.slice(0, -1).some((s) => s.collection);

/** Where the rows of `holder`, an aggregate, a part, a state row or a fold's row,
 *  store the reference: the mapping's property `prop` of the row itself, or of the
 *  child table of the value-object list `list`. */
export function storedReference(
  r: Pick<ScopedReference, "path">,
  holder: Pick<AggregateIR, "name" | "fields">,
  types: AnyTypeScope,
): { list?: ValueCollectionIR; prop: string } {
  const [first, ...rest] = r.path;
  if (rest.length === 0) return { prop: first!.name };
  const field = holder.fields.find((f) => f.name === first!.name);
  const list = first!.collection
    ? valueCollectionsFor(holder).find((c) => c.fieldName === first!.name)
    : undefined;
  const leaf =
    field &&
    voLeaves(list ? "" : field.name, bareMember(field.type).type, types).find(
      (l) => l.path.join(".") === rest.map((s) => s.name).join("."),
    );
  // A list below the first member has no column (`loom.collection-field-unpersisted`).
  if (!leaf || inValueList({ path: r.path.slice(1) }))
    throw new Error(`internal: no column of '${holder.name}' stores '${referencePath(r)}'`);
  return { ...(list ? { list } : {}), prop: leaf.prop };
}

/** The type a member holds, without its `?` and `[]`. */
function bareMember(t: TypeIR): { type: TypeIR; collection: boolean; optional: boolean } {
  let type = t;
  let collection = false;
  let optional = false;
  while (type.kind === "optional" || type.kind === "array") {
    if (type.kind === "optional") {
      optional = true;
      type = type.inner;
    } else {
      collection = true;
      type = type.element;
    }
  }
  return { type, collection, optional };
}

/** An `X id` `fields` hold, with the context declaring `X` where that is not
 *  `ctx`.  An id a value object of another context names bare is of that context. */
interface NamedId {
  path: ReferenceStep[];
  id: Extract<TypeIR, { kind: "id" }>;
  context?: string;
}

/** Every id a record with these `fields` stores: the one classifier of what a
 *  reference is. */
function namedIds(
  fields: readonly { name: string; type: TypeIR; optional?: boolean }[],
  ctx: Pick<BoundedContextIR, "name"> & AnyTypeScope,
): NamedId[] {
  const below = (
    f: { name: string; type: TypeIR; optional?: boolean },
    above: readonly ReferenceStep[],
    home: string | undefined,
    seen: readonly string[],
  ): NamedId[] => {
    const { type, collection, optional } = bareMember(f.type);
    const path = [...above, { name: f.name, collection, optional: optional || !!f.optional }];
    if (type.kind === "id") {
      const context = type.context ?? home;
      return [{ path, id: type, ...(context && context !== ctx.name ? { context } : {}) }];
    }
    if (type.kind !== "valueobject" || seen.includes(type.name)) return [];
    const inner = findValueObjectInScope(ctx, type.name)?.fields ?? [];
    return inner.flatMap((m) => below(m, path, type.context ?? home, [...seen, type.name]));
  };
  return fields.flatMap((f) => below(f, [], undefined, []));
}

/** A persisted reference into another context, and how the deployable reaches
 *  the producer's rows. */
export interface ForeignReference extends Omit<ScopedReference, "scope"> {
  /** The context declaring the target. */
  context: string;
  /** `checked`: the producer's context is hosted beside the writer on the same
   *  storage, so the save probes the row with the producer's by-id read.
   *  `port`: hosted beside the writer on another storage, so the save asks the
   *  producer's read port.
   *  `unreachable`: another deployable, or a context it keeps nothing of here —
   *  nothing to probe.
   *  `unchecked`: the field is declared `unchecked` — stored as given. */
  reach: "checked" | "port" | "unreachable" | "unchecked";
  /** The producer's by-id read gate, evaluated as the caller; undefined when
   *  ungated. */
  gate?: ExprIR;
}

/** Every persisted reference of `agg` (declared in `ctx`) whose target is an
 *  aggregate of another context, with the reach of the deployable `dep`
 *  writing it. */
export function foreignReferences(
  agg: ReferenceHolder,
  ctx: ReferenceScope,
  contexts: readonly BoundedContextIR[],
  deployment: {
    sys: Pick<SystemIR, "resources">;
    dep: Pick<DeployableIR, "contextNames" | "resourceNames">;
  },
): ForeignReference[] {
  const out: ForeignReference[] = [];
  for (const ref of scopedReferences(agg, ctx)) {
    if (ref.targetContext === undefined) continue;
    const found = aggregateAt(
      { name: ref.target, context: ref.targetContext },
      ctx as BoundedContextIR,
      contexts,
    );
    if (!found) continue;
    const producer = found.home;
    const { dep, sys } = deployment;
    const shares = dep.contextNames.includes(producer.name)
      ? sharesDatabase(dep, sys, ctx.name, producer.name)
      : undefined;
    const reached = shares === undefined ? "unreachable" : shares ? "checked" : "port";
    const gate = byIdReadGate(found.agg, producer);
    const { scope: _local, ...shape } = ref;
    out.push({
      ...shape,
      context: producer.name,
      reach: ref.unchecked ? "unchecked" : reached,
      ...(gate ? { gate } : {}),
    });
  }
  return out;
}

/** A reference a workflow's state, a stored event of a stream or a folded row
 *  holds, and how its save asks for the row. */
export interface StateReference {
  /** The members from the record down to the id. */
  path: readonly ReferenceStep[];
  /** The referenced aggregate and the context declaring it. */
  target: string;
  context: string;
  /** `beside`: the target's table is in the database the save runs on.  `port`:
   *  it is in another one, so the save asks the producer's read port. */
  reach: "beside" | "port";
  /** A tenant owns the target's rows.  Otherwise a level narrows who reads them,
   *  which is asked of a user and not of a reaction. */
  owned: boolean;
  /** The by-id read gate of a target in another context. */
  gate?: ExprIR;
}

/** The references of `holder`, a record of `ctx` that is no aggregate, whose save
 *  asks for the row: those an aggregate's save probes under the target's read
 *  scope.  Such a record has no foreign key, so a reference to a global target
 *  is stored as given.
 *
 *  A save for a request admits exactly what an aggregate's save admits.  A save
 *  for a reaction refuses a row of another tenant and admits a missing one: an
 *  event may name a row deleted since, or because of which it was raised. */
export function stateReferences(
  holder: Pick<AggregateIR, "name" | "fields">,
  ctx: ReferenceScope,
  contexts: readonly BoundedContextIR[],
  deployment: Parameters<typeof foreignReferences>[3],
): StateReference[] {
  const record: ReferenceHolder = {
    name: holder.name,
    fields: holder.fields,
    parts: [],
    contains: [],
    capabilities: [],
  };
  const own = scopedReferences(record, ctx)
    .filter((r) => r.scope === "row-tenant")
    .map(
      (r): StateReference => ({
        path: r.path,
        target: r.target,
        context: ctx.name,
        reach: "beside",
        owned: ownedByTenant(
          ctx.aggregates.find((a) => a.name === r.target),
          ctx,
        ),
      }),
    );
  const foreign = foreignReferences(record, ctx, contexts, deployment).flatMap(
    (r): StateReference[] => {
      if (r.reach !== "checked" && r.reach !== "port") return [];
      const home = contexts.find((c) => c.name === r.context);
      const target = home?.aggregates.find((a) => a.name === r.target);
      if (!home || !target || !isScoped(target, home)) return [];
      return [
        {
          path: r.path,
          target: r.target,
          context: r.context,
          reach: r.reach === "port" ? "port" : "beside",
          owned: ownedByTenant(target, home),
          ...(r.gate ? { gate: r.gate } : {}),
        },
      ];
    },
  );
  return [...own, ...foreign];
}

/** A reference a state row, a stored event or a folded row holds to an aggregate
 *  the deployable does not host: nothing can ask for the row. */
export interface UnreachableStateReference {
  /** The declaration that saves it. */
  owner: { kind: "aggregate" | "workflow" | "projection"; name: string };
  /** The record holding the field. */
  holder: string;
  /** The members from the record down to the id. */
  path: readonly ReferenceStep[];
  target: string;
  /** The context that declares the target. */
  targetContext: string;
}

/** The references of `ctx`'s streams, workflows and folded projections `stateReferences`
 *  would ask for if the deployable hosted the target. */
export function unreachableStateReferences(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  deployment: Parameters<typeof foreignReferences>[3],
): UnreachableStateReference[] {
  return stateHolders(ctx).flatMap(({ owner, holder }) =>
    foreignReferences(
      { ...holder, parts: [], contains: [], capabilities: [] },
      ctx,
      contexts,
      deployment,
    )
      .filter((r) => r.reach === "unreachable")
      .filter((r) => {
        const target = aggregateAt({ name: r.target, context: r.context }, ctx, contexts);
        return target !== undefined && isScoped(target.agg, target.home);
      })
      .map((r) => ({
        owner,
        holder: holder.name,
        path: r.path,
        target: r.target,
        targetContext: r.context,
      })),
  );
}

/** Can a reference to `target`, an aggregate of `home`, name a tenant's row? */
export const ownedByTenant = (
  target: AggregateIR | undefined,
  home: Pick<BoundedContextIR, "aggregates">,
): boolean =>
  target !== undefined && referencedRows(target, home.aggregates).some((a) => hasTenantOwned(a));

/** Every reference the streams, workflows and folded projections of `ctx` save: of a
 *  state row, of each event a stream stores, and of a fold's row in a tenant. */
export function contextStateReferences(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  deployment: Parameters<typeof foreignReferences>[3],
): StateReference[] {
  return stateHolders(ctx).flatMap(({ holder }) =>
    stateReferences(holder, ctx, contexts, deployment),
  );
}

/** The references of the workflows and folded projections of `ctx` a save has to ask
 *  for, wherever the target is declared: what a backend that asks for none refuses.
 *  A key that is always the id of the row that raised the event needs no asking. */
export function askedStateReferences(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): { owner: UnreachableStateReference["owner"]; holder: string; ref: ScopedReference }[] {
  return stateHolders(ctx)
    .filter(({ owner }) => owner.kind !== "aggregate")
    .flatMap(({ owner, holder }) =>
      scopedReferences({ ...holder, parts: [], contains: [], capabilities: [] }, ctx, (r) =>
        aggregateAt(r, ctx, contexts),
      )
        .filter((ref) => ref.scope !== "global")
        .filter((ref) => !(owner.name === holder.name && keyedByRaiser(owner, ref, ctx)))
        .map((ref) => ({ owner, holder: holder.name, ref })),
    );
}

/** Whether `ref` is the key of `owner`, and every event that starts or continues an
 *  instance carries in it the id of the aggregate that raised it. */
function keyedByRaiser(
  owner: UnreachableStateReference["owner"],
  ref: ScopedReference,
  ctx: BoundedContextIR,
): boolean {
  const wf = ctx.workflows.find((w) => owner.kind === "workflow" && w.name === owner.name);
  const fold = ctx.projections.find((p) => owner.kind === "projection" && p.name === owner.name);
  const key = wf?.correlationField ?? fold?.correlationField;
  if (key === undefined || referencePath(ref) !== key) return false;
  if (wf?.creates.some((c) => c.triggerKind !== "event")) return false;
  const heard = [
    ...(wf?.creates ?? []).map((c) => ({ ...c, event: c.eventRef, param: c.eventBinding })),
    ...(wf?.subscriptions ?? []),
    ...(fold?.handlers ?? []),
  ];
  return (
    heard.length > 0 &&
    heard.every(({ event, param, eventContext, correlation }) => {
      if (event === undefined || eventContext !== undefined) return false;
      if (correlation === undefined) return raisersId(ctx, event, key);
      return (
        correlation.kind === "member" &&
        correlation.receiver.kind === "ref" &&
        correlation.receiver.name === param &&
        raisersId(ctx, event, correlation.member)
      );
    })
  );
}

/** Whether `field` of `event` is always the id of the aggregate that raises it: no
 *  body but an aggregate's own raises the event, and none is written by hand. */
function raisersId(ctx: BoundedContextIR, event: string, field: string): boolean {
  if (ctx.aggregates.some((a) => a.operations.some((o) => o.extern))) return false;
  if ([...ctx.commandHandlers, ...(ctx.queryHandlers ?? [])].some((h) => h.extern)) return false;
  let others = false;
  eachContextBody(ctx, {}, (b) => {
    if (b.form === "workflow") others ||= workflowEmits(b.stmts).some((s) => s.eventName === event);
  });
  const raisers = ctx.aggregates.filter((a) => raisedBy(a).has(event));
  return !others && raisers.length > 0 && raisers.every((a) => ownIdFields(a)(event, field));
}

/** Every record the event-sourced aggregates, workflows and folded projections of
 *  `ctx` save, with the declaration that saves it. */
function stateHolders(ctx: BoundedContextIR): {
  owner: UnreachableStateReference["owner"];
  holder: Pick<AggregateIR, "name" | "fields">;
}[] {
  return [
    ...ctx.aggregates.flatMap((agg) =>
      streamHolders(agg, ctx).map((holder) => ({
        owner: { kind: "aggregate" as const, name: agg.name },
        holder,
      })),
    ),
    ...ctx.workflows.flatMap((wf) =>
      workflowHolders(wf, ctx).map((holder) => ({
        owner: { kind: "workflow" as const, name: wf.name },
        holder,
      })),
    ),
    ...ctx.projections
      .filter((p) => foldTenancyFor(p) !== undefined)
      .map((p) => ({
        owner: { kind: "projection" as const, name: p.name },
        holder: { name: p.name, fields: p.stateFields },
      })),
  ];
}

/** Whether a request can be answered the refusal of a reference that a stored event
 *  of an aggregate of `contexts`, or the state of a workflow it starts, names
 *  (`stateReferences`).  A target none of them declares counts: another hosted
 *  context may. */
export function recordsCanRefuseReference(contexts: readonly BoundedContextIR[]): boolean {
  const targets = new Map(
    contexts.flatMap((home) => home.aggregates.map((agg) => [agg.name, { agg, home }] as const)),
  );
  return contexts
    .flatMap((c) =>
      [
        ...c.aggregates.flatMap((agg) => streamHolders(agg, c)),
        ...c.workflows
          .filter((wf) => (wf.creates ?? []).some((s) => s.triggerKind !== "event"))
          .flatMap((wf) => workflowHolders(wf, c)),
      ].flatMap((h) => namedIds(h.fields, c)),
    )
    .some(({ id }) => {
      if (id.unchecked) return false;
      const target = targets.get(id.targetName);
      return !target || isScoped(target.agg, target.home);
    });
}

/** The records workflow `wf` of `ctx` saves: its state row, or its key and the
 *  events its stream stores.  An `apply` names an event of its own context. */
export function workflowHolders(
  wf: WorkflowIR,
  ctx: Pick<BoundedContextIR, "events">,
): Pick<AggregateIR, "name" | "fields">[] {
  if (!wf.correlationField) return [];
  const fields = wf.stateFields ?? [];
  if (!wf.eventSourced) return [{ name: wf.name, fields }];
  return [
    { name: wf.name, fields: fields.filter((f) => f.name === wf.correlationField) },
    ...foldedEvents(wf, ctx),
  ];
}

/** The events the stream of `source` stores. */
const foldedEvents = (
  source: Parameters<typeof foldedEventNames>[0],
  ctx: Pick<BoundedContextIR, "events">,
): Pick<AggregateIR, "name" | "fields">[] =>
  foldedEventNames(source).flatMap((name) => {
    const event = ctx.events.find((e) => e.name === name);
    return event ? [{ name, fields: event.fields }] : [];
  });

/** The records an event-sourced aggregate of `ctx` saves: the events its stream
 *  stores, without the fields that only ever carry the aggregate's own id.  Its
 *  state is folded from them, so it names no row they do not.  Empty for an
 *  aggregate that keeps its state. */
export function streamHolders(
  agg: AggregateIR,
  ctx: Pick<BoundedContextIR, "events">,
): Pick<AggregateIR, "name" | "fields">[] {
  if (agg.persistedAs !== "eventLog" || agg.isAbstract) return [];
  const own = ownIdFields(agg);
  return foldedEvents(agg, ctx).map((e) => ({
    name: e.name,
    fields: e.fields.filter((f) => !own(e.name, f.name)),
  }));
}

/** Whether every `emit` of `agg` gives an event's field the aggregate's own id.  An
 *  `extern` operation is written by hand and may give it any. */
function ownIdFields(agg: AggregateIR): (event: string, field: string) => boolean {
  if (agg.operations.some((o) => o.extern)) return () => false;
  const own = new Set<string>();
  const other = new Set<string>();
  const bodies = [
    ...[...agg.operations, ...(agg.creates ?? []), ...(agg.destroys ?? [])].map(
      (c) => c.statements,
    ),
    ...observersOf(agg).map((o) => o.body),
  ];
  for (const top of bodies.flat()) {
    walkStmtsDeep(top, (s) => {
      if (s.kind !== "emit") return;
      for (const f of s.fields) (isOwnId(f.value) ? own : other).add(`${s.eventName}.${f.name}`);
    });
  }
  return (event, field) => own.has(`${event}.${field}`) && !other.has(`${event}.${field}`);
}

const isOwnId = (e: ExprIR): boolean =>
  e.kind === "id" || (e.kind === "member" && e.member === "id" && e.receiver.kind === "this");

/** The references of an event-sourced `agg` its save does not check: those of its
 *  state, less the ones whose rows it asks for as it stores the events they are
 *  folded from.  An event's `unchecked` reference to the same aggregate may be
 *  what a field holds, so then the field is not checked either. */
export function unprobedInStream<R extends Pick<ScopedReference, "target" | "targetContext">>(
  refs: readonly R[],
  agg: AggregateIR,
  ctx: ReferenceScope & Pick<BoundedContextIR, "events">,
  contexts: readonly BoundedContextIR[],
  deployment: { sys: DeclaredSystemIR; dep: DeployableIR },
): R[] {
  const events = streamHolders(agg, ctx);
  const probed = new Set(
    events
      .flatMap((e) => stateReferences(e, ctx, contexts, deployment))
      .map((r) => `${r.context}.${r.target}`),
  );
  for (const { id, context } of events.flatMap((e) => namedIds(e.fields, ctx)))
    if (id.unchecked) probed.delete(`${context ?? ctx.name}.${id.targetName}`);
  // A shared row belongs to no tenant: a stream stores a reference to one as given, in
  // another context as in its own.  Without tenancy no row is a tenant's, and what stays
  // unasked is whether the row exists.
  const untenanted = tenanciesServedBy(deployment.sys, deployment.dep).length === 0;
  const shared = (r: R): boolean => {
    if (agg.persistedAs !== "eventLog" || untenanted) return false;
    const found = aggregateAt({ name: r.target, context: r.targetContext }, ctx, contexts);
    return found !== undefined && !isScoped(found.agg, found.home);
  };
  return refs.filter(
    (r) => !probed.has(`${r.targetContext ?? ctx.name}.${r.target}`) && !shared(r),
  );
}

/** Whether a supplied value is certainly there: a value that can be absent
 *  leaves an optional reference empty, and an empty one is not checked. */
function certainlyPresent(value: ExprIR): boolean {
  if (value.kind === "literal" && value.lit === "null") return false;
  const type = "memberType" in value ? value.memberType : "type" in value ? value.type : undefined;
  return (type as TypeIR | undefined)?.kind !== "optional";
}

/** Which of `refs`, references of `agg`, a call statement of a body writes with
 *  a value its save is sure to check: a create's fields, or the fields the
 *  called operation assigns.  Root fields only, and not a list, which may be
 *  empty, nor what a value object given whole may leave out. */
export function writtenReferences(
  call: WorkflowStmtIR,
  agg: AggregateIR,
  refs: readonly ForeignReference[],
): ForeignReference[] {
  const values = new Map<string, ExprIR>();
  const assigned = (body: readonly StmtIR[]): void => {
    for (const st of body) {
      if (st.kind === "assign" && st.target.segments.length === 1)
        values.set(st.target.segments[0]!, st.value);
    }
  };
  if (call.kind === "factory-let") {
    assigned(canonicalCreate(agg)?.statements ?? []);
    for (const f of call.fields) values.set(f.name, f.value);
  } else if (call.kind === "op-call") {
    assigned(agg.operations.find((o) => o.name === call.op)?.statements ?? []);
  }
  return refs.filter((r) => {
    const value = values.get(rowFieldOf(r));
    if (value === undefined || r.via.length > 0 || r.collection) return false;
    return !r.optional || (!inValueObject(r) && certainlyPresent(value));
  });
}
