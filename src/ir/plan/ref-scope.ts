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
import { canonicalCreate } from "../util/canonical-lifecycle.js";
import { isTphConcrete, rootBaseOf, tphConcretesOf } from "../util/inheritance.js";
import { tenantField } from "../util/tenant-field.js";
import { hasTenantOwned } from "../util/tenant-stance.js";
import { aggregateAt } from "./declaration-home.js";
import { foldedEventNames } from "./event-log.js";
import { byIdReadGate } from "./gate-ladder.js";
import { sharesStorage } from "./gathered-read.js";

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

/** One persisted reference column and the scope it resolves in. */
export interface ScopedReference {
  /** The contained part declaring the field; `undefined` for the aggregate's
   *  own field. */
  part?: string;
  /** The containment chain from the root to the part; empty for a root
   *  field. */
  via: ContainStep[];
  /** The field name as declared. */
  field: string;
  /** The referenced aggregate. */
  target: string;
  /** The context declaring the target, where that is not the writer's own. */
  targetContext?: string;
  /** `X id[]`: every element resolves in the scope. */
  collection: boolean;
  /** `X id?`: an absent reference is admitted. */
  optional: boolean;
  /** Declared `unchecked`: stored as given, so its scope is `global` (no
   *  probe) whatever the target's tenancy. */
  unchecked: boolean;
  scope: RefScope;
}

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

/** Every persisted `X id` column of `agg` (its own fields, then each
 *  contained part's, depth first), with the scope it resolves in.  The field
 *  `tenantOwned` declares is none: no caller names it, and no save looks the
 *  tenant up.  `hosted` is
 *  the aggregates whose tables live beside `agg`'s (its context's);
 *  `elsewhere` resolves any other target (the rest of the system), so a
 *  tenant-scoped target there reads as `unresolvable` rather than `global`. */
export function scopedReferences(
  agg: ReferenceHolder,
  hosted: readonly AggregateIR[],
  elsewhere: (
    ref: FromContext & { name: string },
  ) => { agg: AggregateIR; home: Pick<BoundedContextIR, "aggregates"> } | undefined = () =>
    undefined,
): ScopedReference[] {
  const byName = new Map(hosted.map((a) => [a.name, a]));
  const parts = new Map(agg.parts.map((p) => [p.name, p]));
  const out: ScopedReference[] = [];
  const visit = (
    fields: readonly { name: string; type: TypeIR }[],
    via: ContainStep[],
    part?: string,
  ): void => {
    for (const f of fields) {
      const ref = referenceShape(f.type);
      if (!ref) continue;
      const local = ref.context === undefined ? byName.get(ref.target) : undefined;
      const target = local
        ? { agg: local, home: { aggregates: hosted } }
        : elsewhere({ name: ref.target, context: ref.context });
      out.push({
        ...(part !== undefined ? { part } : {}),
        via,
        field: f.name,
        target: ref.target,
        ...(ref.context !== undefined ? { targetContext: ref.context } : {}),
        collection: ref.collection,
        optional: ref.optional,
        unchecked: ref.unchecked,
        scope:
          target && !ref.unchecked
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
export function admittedReferences(
  agg: AggregateIR,
  hosted: readonly AggregateIR[],
): ScopedReference[] {
  return scopedReferences(agg, hosted).filter((r) => r.scope === "row-tenant");
}

/** The references of `agg` a save checks because of the subtypes of the base they name,
 *  which carry the scope their base does not. */
export function baseReferences(
  agg: AggregateIR,
  hosted: readonly AggregateIR[],
): ScopedReference[] {
  return admittedReferences(agg, hosted).filter((r) => {
    const target = hosted.find((a) => a.name === r.target);
    return target?.isAbstract && refScopeOf([loweredAggregate(target)], true) === "global";
  });
}

/** The references of `agg` the foreign key alone would admit too widely: a
 *  global reference to a subtype, or to a base in the middle, whose table its
 *  siblings share.  The save asks that the row is of the named type. */
export function subtypeReferences(
  agg: AggregateIR,
  hosted: readonly AggregateIR[],
): ScopedReference[] {
  const pool = [...hosted];
  return scopedReferences(agg, hosted).filter((r) => {
    const target = pool.find((a) => a.name === r.target);
    return (
      r.scope === "global" &&
      !r.unchecked &&
      target !== undefined &&
      (isTphConcrete(target, pool) ||
        (rootBaseOf(target, pool) !== target && referencedRows(target, pool).length > 0))
    );
  });
}

function referenceShape(
  t: TypeIR,
):
  | { target: string; context?: string; collection: boolean; optional: boolean; unchecked: boolean }
  | undefined {
  let cur = t;
  let collection = false;
  let optional = false;
  while (cur.kind === "optional" || cur.kind === "array") {
    if (cur.kind === "optional") {
      optional = true;
      cur = cur.inner;
    } else {
      collection = true;
      cur = cur.element;
    }
  }
  return cur.kind === "id"
    ? {
        target: cur.targetName,
        context: cur.context,
        collection,
        optional,
        unchecked: cur.unchecked === true,
      }
    : undefined;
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
   *  `unreachable`: another deployable, or a context with no state binding
   *  here — nothing to probe.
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
  ctx: Pick<BoundedContextIR, "name" | "aggregates">,
  contexts: readonly BoundedContextIR[],
  deployment: {
    sys: Pick<SystemIR, "dataSources">;
    dep: Pick<DeployableIR, "contextNames" | "dataSourceNames">;
  },
): ForeignReference[] {
  const out: ForeignReference[] = [];
  for (const ref of scopedReferences(agg, ctx.aggregates)) {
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
      ? sharesStorage(dep, sys, ctx.name, producer.name)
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

/** A reference a workflow's state, a stored event of its stream or a folded
 *  row holds, and how its save asks for the row. */
export interface StateReference {
  field: string;
  /** The referenced aggregate and the context declaring it. */
  target: string;
  context: string;
  collection: boolean;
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
  ctx: Pick<BoundedContextIR, "name" | "aggregates">,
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
  const own = scopedReferences(record, ctx.aggregates)
    .filter((r) => r.scope === "row-tenant")
    .map(
      (r): StateReference => ({
        field: r.field,
        target: r.target,
        context: ctx.name,
        collection: r.collection,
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
          field: r.field,
          target: r.target,
          context: r.context,
          collection: r.collection,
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
  owner: { kind: "workflow" | "projection"; name: string };
  /** The record holding the field. */
  holder: string;
  field: string;
  target: string;
  /** The context that declares the target. */
  targetContext: string;
}

/** The references of `ctx`'s workflows and folded projections `stateReferences`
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
        field: r.field,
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

/** Every reference the workflows and folded projections of `ctx` save: of a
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

/** Every record the workflows and folded projections of `ctx` save, with the
 *  declaration that saves it. */
function stateHolders(ctx: BoundedContextIR): {
  owner: UnreachableStateReference["owner"];
  holder: Pick<AggregateIR, "name" | "fields">;
}[] {
  return [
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

/** Whether a start of a workflow of `contexts` can answer the refusal of a
 *  reference its state names (`stateReferences`).  A target none of them declares
 *  counts: another hosted context may. */
export function startsCanRefuseReference(contexts: readonly BoundedContextIR[]): boolean {
  const targets = new Map(
    contexts.flatMap((home) => home.aggregates.map((agg) => [agg.name, { agg, home }] as const)),
  );
  return contexts
    .flatMap((c) =>
      c.workflows
        .filter((wf) => (wf.creates ?? []).some((s) => s.triggerKind !== "event"))
        .flatMap((wf) => workflowHolders(wf, c)),
    )
    .flatMap((h) => h.fields)
    .some((f) => {
      const ref = referenceShape(f.type);
      if (!ref || ref.unchecked) return false;
      const target = targets.get(ref.target);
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
    ...foldedEventNames(wf).flatMap((name) => {
      const event = ctx.events.find((e) => e.name === name);
      return event ? [{ name, fields: event.fields }] : [];
    }),
  ];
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
 *  empty. */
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
    const value = values.get(r.field);
    if (value === undefined || r.via.length > 0 || r.collection) return false;
    return !r.optional || certainlyPresent(value);
  });
}
