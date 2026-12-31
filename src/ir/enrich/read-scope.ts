// Phase ⑥ read fact — `readScope`: every restriction a read of an aggregate
// must apply, in one ordered, typed list.
//
// A read of `Car` (a TPH concrete of `Vehicle is softDeletable`, in a
// `tenantOwned` hierarchy, with `filter this.seats > 0`) must apply four things:
// the `kind = 'Car'` discriminator, the inherited `softDeletable` filter, the
// tenancy stance's predicate, and the bare filter.  Every one of those is
// already a fact on the enriched IR — the discriminator is a function of the
// `extends` chain, and enrichment has merged every filter (inherited first,
// see `inherited-capabilities.ts`; tenancy widened by `policy` levels; `deny`
// appended) into `contextFilters` with its `contextFilterOrigins` provenance.
// What no backend had was ONE answer to "which of these apply to this read,
// which may `ignoring` drop, and where is each one declared" — so each backend
// re-derived it from the three index-aligned arrays, and they drifted.
//
// The fact is DERIVED, never stamped (CLAUDE.md "Derive, don't stamp"): it is a
// pure function of the enriched aggregate and its context's aggregate pool, so
// it is computed on demand by the accessors below and cannot go stale against
// the arrays it reads.  Backends consume `readScopeFor` (a concrete or a
// standalone aggregate) and, for a TPH root's polymorphic read,
// `subtypeRestrictions` — each concrete's own filters in ROOT-HOSTED,
// discriminator-guarded form (`kind <> 'Car' OR <pred>`).  That shape is the
// one every ORM agrees on: EF Core, Hibernate, SQLAlchemy and MikroORM apply a
// filter declared on a subtype only to queries OF that subtype, never to a
// query of the base, and EF/Hibernate additionally require filters to be
// declared on the root.
//
// Reads with no declared order get the deterministic `id` order: `readOrderFor`.
// The database's physical order moves a row whenever an update rewrites it, so
// an unordered read answers differently from run to run and backend to backend.
// Where ids are UUIDv7 (node), `id` order also tracks creation order.

import { RUNTIME_ROW_TENANT } from "../../util/tenant-names.js";
import type { AggregateIR, ExprIR, SortTermIR, TypeIR } from "../types/loom-ir.js";
import { exprUsesCurrentUser } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import {
  type AggPool,
  baseOf,
  discriminatorValue,
  isMiddleTphBase,
  isTpcBase,
  isTphBase,
  tpcConcretesOf,
  tphConcretesOf,
} from "../util/inheritance.js";
import {
  composeRowScope,
  type RowScopePolicy,
  rowScope,
  splitRowScope,
} from "../util/row-scope.js";
import { defaultSortOrder } from "../util/sortable-fields.js";
import {
  isDenyFilter,
  TENANCY_SELF_SCOPE_ORIGIN,
  TENANT_OWNED_CAPABILITY,
} from "../util/tenant-stance.js";
import { walkExprDeep } from "../util/walk.js";

/** What a restriction is.
 *
 *   - `discriminator` — the TPH `kind = '<Concrete>'` scope over the shared
 *                       table.  Carries no predicate; each backend spells its
 *                       discriminator column.  Never bypassable.
 *   - `tenancy`       — the tenant boundary: `tenantOwned`'s floor, or the
 *                       registry's derived self-scope.  See `tenancy`.
 *   - `capability`    — a filter a capability contributed (`softDeletable`).
 *   - `deny`          — a `policy { deny on X }` carve-out (always false).
 *                       Never bypassable.
 *   - `filter`        — a bare, author-written `filter <expr>`.  Never
 *                       bypassable: `ignoring` names capabilities only. */
export type ReadRestrictionKind = "discriminator" | "tenancy" | "capability" | "deny" | "filter";

/** The tenancy stance a `tenancy` restriction enforces, read off its origin:
 *  `tenant` the flat `tenantId ==` floor, `self` the registry's own-row scope
 *  (`this.id == currentUser.<claim>`). */
export type TenancyStance = "tenant" | "self";

/** One restriction a read applies. */
export interface ReadRestriction {
  kind: ReadRestrictionKind;
  /** The row predicate over the candidate (`this`).  Absent only for a
   *  `discriminator`, which is a column equality each backend spells. */
  predicate?: ExprIR;
  /** The concrete's discriminator value (`discriminator` restrictions only). */
  discriminator?: string;
  /** Set when the predicate is exactly one named `criterion` reference — for
   *  backends that call the reified criterion instead of inlining the body. */
  criterionRef?: { name: string; args: ExprIR[] };
  /** The provenance `ignoring <name>` resolves against: the contributing
   *  capability (`softDeletable`, `tenantOwned`), or the `tenancy` marker for
   *  the registry self-scope (reachable only by `ignoring *`).  Undefined for a
   *  bare filter, a deny and a discriminator. */
  capability?: string;
  /** True when some `ignoring` clause can drop this restriction — exactly the
   *  restrictions with a `capability`. */
  bypassable: boolean;
  /** The aggregate that declares the restriction: an ancestor for an inherited
   *  filter, the aggregate itself otherwise. */
  declaredOn: string;
  /** True when `declaredOn` is an ancestor (the filter reached this aggregate
   *  through `extends`). */
  inherited: boolean;
  /** The tenancy stance (`tenancy` restrictions only). */
  tenancy?: TenancyStance;
  /** The restriction's index in `contextFilters` of the aggregate it was
   *  derived for (the concrete, for a subtype restriction): the slot an emitter
   *  keys a per-filter name on, stable under `ignoring`.
   *  Absent for a discriminator and a projection's floor. */
  slot?: number;
}

/** A subtype's restriction hosted on its TPH root, guarded by the subtype's
 *  discriminator: it constrains rows whose `kind` is `discriminator` and leaves
 *  every other row alone — `kind <> '<discriminator>' OR <predicate>`. */
export interface GuardedReadRestriction {
  discriminator: string;
  restriction: ReadRestriction;
}

/** A read's `ignoring` stance — `ignoring *` (`bypassAll`) or `ignoring A, B`
 *  (`bypassCaps`), as carried on `FindIR`, a repo-run stmt or a projection
 *  query. */
export interface ReadBypass {
  bypassAll?: boolean;
  bypassCaps?: readonly string[];
}

export interface ReadScopeOptions {
  /** The read's `ignoring` clause; restrictions it names are omitted. */
  ignoring?: ReadBypass;
  /** The context's `policy {}` rules.  Given, the `tenancy` restriction's
   *  predicate is composed from the row-scope fact (`rowScope`); omitted, it
   *  is the composite enrichment stored in `contextFilters`, which is the same
   *  expression (`test/ir/plan/row-scope.test.ts` holds the two equal). */
  policy?: { rules: RowScopePolicy; principalIdType: TypeIR };
  /** The tenancy restriction as its floor and its reach, the reach with no
   *  provenance so that no `ignoring` drops it (`AggregateIR.rowScopeSplit`).
   *  A live backend asks for it. */
  split?: boolean;
}

/** Every restriction one read of an aggregate applies. */
export interface ReadScope {
  aggregate: string;
  /** Applied conjunctively, in order: the discriminator first, then the
   *  filters root-most ancestor first and the aggregate's own last — the
   *  `contextFilters` order enrichment establishes. */
  restrictions: readonly ReadRestriction[];
  /** Non-empty only for a TPH root: each concrete's restrictions the root does
   *  not itself host, discriminator-guarded, concretes in pool order.  A
   *  polymorphic read of the root applies `restrictions` AND every entry. */
  subtypeRestrictions: readonly GuardedReadRestriction[];
  /** The restrictions the read's `ignoring` clause drops — the aggregate's own
   *  first, then a TPH root's subtype restrictions — in the order they would
   *  otherwise apply.  Empty without a clause. */
  dropped: readonly ReadRestriction[];
}

/** True when the read carries an `ignoring` clause that names something:
 *  `ignoring *`, or `ignoring A, …` with at least one capability. */
export function hasIgnoring(ignoring: ReadBypass | undefined): boolean {
  return !!ignoring && (!!ignoring.bypassAll || (ignoring.bypassCaps?.length ?? 0) > 0);
}

/** True when `ignoring` drops a restriction of this provenance: `ignoring *`
 *  drops every capability-provenanced restriction, a named clause only the one
 *  it names.  Restrictions without provenance are never dropped.  This is the
 *  one answer to "does this clause drop that filter": every backend that names
 *  the filters a read switches off asks it here. */
export function ignoringDrops(capability: string | undefined, ignoring?: ReadBypass): boolean {
  if (!ignoring || capability === undefined) return false;
  if (ignoring.bypassAll) return true;
  return (ignoring.bypassCaps ?? []).includes(capability);
}

function tenancyStanceOf(origin: string | undefined): TenancyStance | undefined {
  if (origin === TENANCY_SELF_SCOPE_ORIGIN) return "self";
  if (origin === TENANT_OWNED_CAPABILITY) return "tenant";
  return undefined;
}

/** `agg` and its ancestors, root-most first. */
function lineage(agg: AggregateIR, pool: AggPool): AggregateIR[] {
  const out: AggregateIR[] = [agg];
  const seen = new Set<string>([agg.name]);
  let cur = baseOf(agg, pool);
  while (cur && !seen.has(cur.name)) {
    out.unshift(cur);
    seen.add(cur.name);
    cur = baseOf(cur, pool);
  }
  return out;
}

/** Every filter restriction on `agg`, bypass not yet applied.  The `i`-th
 *  `contextFilters` entry is declared on the root-most ancestor whose own
 *  (merged) list already reaches index `i` — enrichment puts each ancestor's
 *  filters ahead of its descendants'. */
function filterRestrictions(
  agg: AggregateIR,
  pool: AggPool,
  policy?: ReadScopeOptions["policy"],
  split = false,
): ReadRestriction[] {
  const chain = lineage(agg, pool);
  const scope = policy && rowScope(agg, "read", policy.rules, policy.principalIdType);
  const composed = scope && composeRowScope(scope);
  return loweredAggregate(agg).contextFilters.flatMap((stored, i): ReadRestriction[] => {
    const origin = loweredAggregate(agg).contextFilterOrigins[i];
    const tenancy = tenancyStanceOf(origin);
    const predicate =
      tenancy && composed
        ? composed
        : i === agg.reachSlot && scope
          ? (splitRowScope(scope)?.reach ?? stored)
          : stored;
    const host = chain.find((a) => loweredAggregate(a).contextFilters.length > i) ?? agg;
    const kind: ReadRestrictionKind = isDenyFilter(predicate)
      ? "deny"
      : tenancy
        ? "tenancy"
        : origin !== undefined
          ? "capability"
          : "filter";
    const criterionRef = loweredAggregate(agg).contextFilterRefs[i];
    const parts = split && tenancy ? agg.rowScopeSplit?.read : undefined;
    const whole: ReadRestriction = {
      kind,
      predicate: parts?.floor ?? predicate,
      ...(criterionRef ? { criterionRef } : {}),
      ...(origin !== undefined ? { capability: origin } : {}),
      bypassable: origin !== undefined,
      declaredOn: host.name,
      inherited: host !== agg,
      ...(tenancy ? { tenancy } : {}),
      slot: i,
    };
    if (!parts) return [whole];
    const { capability: _dropped, ...rest } = whole;
    return [whole, { ...rest, predicate: parts.reach, bypassable: false }];
  });
}

/** The restrictions a read of `agg` applies (resolved within its context's
 *  aggregate `pool`), with the read's `ignoring` clause applied.  For a TPH
 *  root, `subtypeRestrictions` carries the root-hosted, discriminator-guarded
 *  form of every concrete's own restrictions. */
export function readScopeFor(
  agg: AggregateIR,
  pool: AggPool,
  opts: ReadScopeOptions = {},
): ReadScope {
  const kept = (r: ReadRestriction): boolean => !ignoringDrops(r.capability, opts.ignoring);
  const dropped: ReadRestriction[] = [];
  const keep = (r: ReadRestriction): boolean => {
    if (kept(r)) return true;
    dropped.push(r);
    return false;
  };
  const discriminator = discriminatorValue(agg, pool);
  const restrictions: ReadRestriction[] = [
    ...(discriminator
      ? [
          {
            kind: "discriminator" as const,
            discriminator,
            bypassable: false,
            declaredOn: agg.name,
            inherited: false,
          },
        ]
      : []),
    ...filterRestrictions(agg, pool, opts.policy, opts.split).filter(keep),
  ];
  const subtypeRestrictions: GuardedReadRestriction[] = isTphBase(agg, pool)
    ? tphConcretesOf(agg, pool).flatMap((concrete) => {
        const hosted = loweredAggregate(agg).contextFilters.length;
        const d = discriminatorValue(concrete, pool)!;
        return filterRestrictions(concrete, pool, opts.policy, opts.split)
          .slice(hosted)
          .filter(keep)
          .map((restriction) => ({ discriminator: d, restriction }));
      })
    : [];
  return { aggregate: agg.name, restrictions, subtypeRestrictions, dropped };
}

/** The read scope of a tenant-scoped FOLDED projection's rows
 *  (`fold-tenancy.ts`): the `tenantOwned` floor over the row's `tenantId`
 *  column — `this.tenantId == currentUser.<claim>`, the predicate a
 *  `tenantOwned` table read applies. */
export function foldRowReadScope(
  projection: string,
  claim: string,
  opts: ReadScopeOptions = {},
): ReadScope {
  const str: TypeIR = { kind: "primitive", name: "string" };
  const user: TypeIR = { kind: "entity", name: "__User__", declKind: "principal" };
  const predicate: ExprIR = {
    kind: "binary",
    op: "==",
    left: {
      kind: "member",
      receiver: { kind: "this" },
      member: RUNTIME_ROW_TENANT,
      receiverType: { kind: "entity", name: projection, declKind: "projection" },
      memberType: str,
    },
    right: {
      kind: "member",
      receiver: { kind: "ref", name: "currentUser", refKind: "current-user", type: user },
      member: claim,
      receiverType: user,
      memberType: str,
    },
    leftType: str,
    rightType: str,
    resultType: { kind: "primitive", name: "bool" },
  } as ExprIR;
  const floor: ReadRestriction = {
    kind: "tenancy",
    predicate,
    capability: TENANT_OWNED_CAPABILITY,
    bypassable: true,
    declaredOn: projection,
    inherited: false,
    tenancy: "tenant",
  };
  const drops = ignoringDrops(floor.capability, opts.ignoring);
  return {
    aggregate: projection,
    restrictions: drops ? [] : [floor],
    subtypeRestrictions: [],
    dropped: drops ? [floor] : [],
  };
}

/** The discriminator a read of `agg` is scoped by, or undefined when it reads
 *  a table of its own. */
export function readDiscriminator(scope: ReadScope): string | undefined {
  return scope.restrictions.find((r) => r.kind === "discriminator")?.discriminator;
}

/** The predicate-carrying restrictions of a scope (everything but the
 *  discriminator), in application order. */
export function readFilterRestrictions(
  scope: ReadScope,
): (ReadRestriction & { predicate: ExprIR })[] {
  return scope.restrictions.filter(
    (r): r is ReadRestriction & { predicate: ExprIR } => r.predicate !== undefined,
  );
}

/** One ORDER BY term over a candidate column. */
export interface ReadOrderTerm {
  field: string;
  direction: "asc" | "desc";
}

/** The order a read returns rows in: its declared terms with `id` appended as
 *  the tie-break, or `id` ascending when it declares none — no read is left to the
 *  database's physical order. */
export function readOrderFor(declared?: readonly SortTermIR[]): ReadOrderTerm[] {
  return defaultSortOrder(declared) ?? [{ field: "id", direction: "asc" }];
}

/** `readOrderFor` in `SortTermIR` form, for the emitters that render a
 *  retrieval's `sort:` through their own sort-path renderer: the declared terms
 *  with an `id asc` term appended unless one already sorts by `id`.  An
 *  unsorted retrieval — a criterion `find(C)` taking the first match, or
 *  `all(C)` — therefore reads in `id` order on every backend instead of the
 *  database's physical order, so every backend answers the same first row. */
export function readSortFor(declared?: readonly SortTermIR[]): SortTermIR[] {
  const terms = [...(declared ?? [])];
  if (!terms.some((t) => t.path.length === 1 && t.path[0]!.name === "id")) {
    terms.push({ path: [{ name: "id", collection: false }], direction: "asc" });
  }
  return terms;
}

// ---------------------------------------------------------------------------
// The polymorphic base read — `find all <Base>` as ONE native query.
//
// A read of an abstract base returns every row as its real subtype, filtered
// by each subtype's own restrictions, in ONE global order, paged globally.
// Concatenating the subtypes' own reads gets all three wrong: the order is per
// subtype, a page is per subtype, and a backend that forgets one subtype's
// filter serves the rows it filters.  The fact below is the one answer every
// backend renders natively:
//
//   - TPH (`sharedTable`): one query over the root's table.  `restrictions`
//     are the root's own (every row passes them); `subtypeRestrictions` are
//     each concrete's own, root-hosted and discriminator-guarded.  The row's
//     discriminator picks the variant it hydrates as.
//   - TPC (`ownTable`): one table per concrete, so each variant carries its
//     own full `scope`; the backend unions them (`UNION ALL`) or merges the
//     per-concrete ordered reads, then applies `order` and paging to the merge.
//
// Every variant's wire `tag` is the concrete's name: the `type` discriminator
// a tagged union carries on the wire (docs/payloads.md), so a polymorphic
// read answers the same tagged body on every backend.
// ---------------------------------------------------------------------------

/** One concrete subtype a polymorphic base read can return. */
export interface PolymorphicReadVariant {
  /** The concrete aggregate's name. */
  aggregate: string;
  /** The wire `type` tag the row carries (the concrete's name). */
  tag: string;
  /** The `kind` value that selects this variant (TPH only). */
  discriminator?: string;
  /** Every restriction a read of this concrete alone applies — what a TPC
   *  backend puts on this concrete's arm of the union. */
  scope: ReadScope;
}

/** A polymorphic read of an abstract base: every row its real subtype, one
 *  global order, paged globally. */
export interface PolymorphicRead {
  base: string;
  layout: "sharedTable" | "ownTable";
  /** TPH: the restrictions every row of the root's table must pass.  Empty
   *  for TPC, which has no base table. */
  restrictions: readonly ReadRestriction[];
  /** TPH: each concrete's own restrictions, root-hosted and guarded by its
   *  discriminator (`kind <> 'Car' OR <pred>`), applied conjunctively.  Empty
   *  for TPC. */
  subtypeRestrictions: readonly GuardedReadRestriction[];
  /** The concretes, in pool order. */
  variants: readonly PolymorphicReadVariant[];
  /** The one global order the read returns rows in, before paging. */
  order: readonly ReadOrderTerm[];
}

/** The polymorphic read of `base` within `pool`, or undefined when `base` is
 *  no polymorphic read home.  The read homes are a TPH ROOT base and a TPC
 *  base, each with at least one concrete; an intermediate abstract TPH base
 *  owns no table and is read by `baseReadFor`.  The `ignoring` clause applies to
 *  the root and to every variant alike. */
export function polymorphicReadFor(
  base: AggregateIR,
  pool: AggPool,
  opts: ReadScopeOptions = {},
): PolymorphicRead | undefined {
  const tph = isTphBase(base, pool);
  if (!tph && !isTpcBase(base, pool)) return undefined;
  const concretes = tph ? tphConcretesOf(base, pool) : tpcConcretesOf(base, pool);
  if (concretes.length === 0) return undefined;
  const variants = concretes.map((c): PolymorphicReadVariant => {
    const discriminator = tph ? discriminatorValue(c, pool) : undefined;
    return {
      aggregate: c.name,
      tag: c.name,
      ...(discriminator ? { discriminator } : {}),
      scope: readScopeFor(c, pool, opts),
    };
  });
  const root = tph ? readScopeFor(base, pool, opts) : undefined;
  return {
    base: base.name,
    layout: tph ? "sharedTable" : "ownTable",
    restrictions: root?.restrictions ?? [],
    subtypeRestrictions: root?.subtypeRestrictions ?? [],
    variants,
    order: readOrderFor(),
  };
}

/** `polymorphicReadFor`, and the read of a base in the middle of a shared table: the
 *  merge of the concretes below it, each under its own whole `scope` (its `kind`
 *  included), so it states no restriction of its own.  The table has one identity, so
 *  the middle base is read by id as its root is.  A frozen backend has no reader for it
 *  (`route:middleBaseRead@api`). */
export function baseReadFor(
  base: AggregateIR,
  pool: AggPool,
  opts: ReadScopeOptions = {},
): PolymorphicRead | undefined {
  if (!isMiddleTphBase(base, pool)) return polymorphicReadFor(base, pool, opts);
  const concretes = tphConcretesOf(base, pool);
  if (concretes.length === 0) return undefined;
  return {
    base: base.name,
    layout: "sharedTable",
    restrictions: [],
    subtypeRestrictions: [],
    variants: concretes.map((c) => ({
      aggregate: c.name,
      tag: c.name,
      discriminator: c.name,
      scope: readScopeFor(c, pool, opts),
    })),
    order: readOrderFor(),
  };
}

// ---------------------------------------------------------------------------
// `exists <Agg> as s where …` — the quantified aggregate's read scope.
//
// Every backend renders the quantifier as an EXISTS subquery that carries the
// quantified aggregate's own restrictions (tenant floor, capability filters,
// deny), so an `exists` never sees a row its caller could not read.  These two
// helpers are the one place that scope is read, and the one place a renderer
// asks whether a predicate needs the request principal once those inner
// restrictions are counted.
// ---------------------------------------------------------------------------

/** The read restrictions an `exists` over `aggregate` ANDs into its subquery:
 *  every predicate a plain read of it applies.  Empty when `aggregate` is not
 *  in `pool` (the validator has refused that quantifier). */
export function existsScopePredicates(
  aggregate: string,
  pool: AggPool,
  ignoring: readonly string[] = [],
  opts: Pick<ReadScopeOptions, "split"> = {},
): ExprIR[] {
  const agg = pool.find((a) => a.name === aggregate);
  if (!agg) return [];
  return readFilterRestrictions(readScopeFor(agg, pool, opts))
    .filter((r) => r.capability === undefined || !ignoring.includes(r.capability))
    .map((r) => r.predicate);
}

/** `exprUsesCurrentUser`, counting the read scope every `exists` inside `e`
 *  carries: a predicate that names no principal itself still needs one when it
 *  quantifies over a tenant-scoped aggregate. */
export function exprReadsPrincipal(e: ExprIR | undefined, pool: AggPool): boolean {
  return readsPrincipal(e, pool, new Set());
}

function readsPrincipal(e: ExprIR | undefined, pool: AggPool, seen: Set<string>): boolean {
  if (exprUsesCurrentUser(e)) return true;
  let found = false;
  walkExprDeep(e, (x) => {
    if (found || x.kind !== "exists" || seen.has(x.aggregate)) return;
    seen.add(x.aggregate);
    found = existsScopePredicates(x.aggregate, pool, x.ignoring).some((p) =>
      readsPrincipal(p, pool, seen),
    );
  });
  return found;
}

/** `exprs` plus the read scope of every `exists` inside them (transitively,
 *  each quantified aggregate once) — for a renderer that collects what a
 *  predicate BINDS (principal parameters) and must see the restrictions the
 *  subqueries carry, which are not children of the predicate itself. */
export function withExistsScopes(exprs: readonly ExprIR[], pool: AggPool): ExprIR[] {
  const out = [...exprs];
  const seen = new Set<string>();
  for (let i = 0; i < out.length; i++) {
    walkExprDeep(out[i], (x) => {
      if (x.kind !== "exists" || seen.has(x.aggregate)) return;
      seen.add(x.aggregate);
      out.push(...existsScopePredicates(x.aggregate, pool, x.ignoring));
    });
  }
  return out;
}
