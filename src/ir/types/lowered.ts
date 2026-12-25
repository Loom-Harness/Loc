// The members a node carries that only `src/ir/` may read.
//
// `FieldIR`, `WireField`, `AggregateIR`, `UniqueKeyIR`,
// `OperationIR`, `FindIR`, `ProjectionQueryIR`, `WorkflowIR`, `EventIR`,
// `EnumIR`, `ValueObjectIR`, `PayloadIR`,
// `DataSourceIR`, `ProjectionIR`,
// `ProjectionOnIR` and `DeclaredSystemIR` are the types everything outside
// `src/ir/` holds.  They do not name the members declared here, so a generator
// that reads one does not compile: what it needs is the answer of a function
// in `src/ir/`.  The object is the same one; the doors here are the only way
// from the narrow type to the full one.
//
// This module is not in the `loom-ir.ts` barrel, and only `src/ir/` imports
// it, types included (`test/platform/pipeline-layering.test.ts`): where a member
// added here is optional, the narrow type is assignable to the full one and
// naming the full type is enough to read it.

import type { AggregateIR, ObserverIR, SavePreconditionIR } from "./aggregate.js";
import type { EnumIR, EventIR, FindIR, PayloadIR, ReadGated, ValueObjectIR } from "./context.js";
import type { DataSourceIR } from "./deployment.js";
import type { ExprIR } from "./expr.js";
import type { FieldIR, OperationIR, ParamIR, UniqueKeyIR, WireField } from "./members.js";
import type { ProjectionIR, ProjectionOnIR, ProjectionQueryIR } from "./projection.js";
import type { StmtIR } from "./stmt.js";
import type { DeclaredSystemIR, RoleDeclIR } from "./system.js";
import type { WorkflowIR } from "./workflow.js";

/** A `mask unless <expr>` read-mask predicate (authorization.md §5) — a
 *  `currentUser`-only bool (+ constants, never the row, like a `requires`
 *  gate).  The field's wire value is REDACTED (null) UNLESS it holds; every
 *  wire consumer that redacts reads it, and the reference OpenAPI document
 *  types the field nullable.  Absent = the field is always visible. */
interface Masked {
  maskUnless?: ExprIR;
}

/** A field as lowering builds it. */
export interface LoweredFieldIR extends FieldIR, Masked {}

export const loweredField = (f: FieldIR): LoweredFieldIR => f;

/** A wire field as the projections build it: a `property` row carries its
 *  originating field's mask. */
export interface LoweredWireField extends WireField, Masked {}

export const loweredWireField = (w: WireField): LoweredWireField => w;

/** An aggregate as lowering builds it. */
export interface LoweredAggregateIR extends AggregateIR {
  /** `observe` members: bodies run after the write of their join points, in
   *  the save's transaction.  Read through `src/ir/plan/observers.ts`. */
  observers?: ObserverIR[];
  /** Save-time preconditions (`precondition onUpdate|onDelete <expr> [else
   * <Error>]`), hand-written on the aggregate, spliced from a capability, or
   * propagated from the enclosing context — inherited first, then own.  Read
   * through `src/ir/plan/save-preconditions.ts`, never directly by a target. */
  savePreconditions: SavePreconditionIR[];
  // The four stored row-filter members.  `src/ir/plan/row-scope.ts` and
  // `src/ir/enrich/read-scope.ts` turn them into what a target renders.
  /** Filter predicates contributed by `filter <expr>` declarations
   * (hand-written or macro-emitted) on the aggregate, plus any
   * propagated from the enclosing context.  Each entry is a lowered
   * Loom expression evaluated against a lambda-bound row in the
   * query layer.  Backends install them via their query-filter API
   * (.NET: per-capability `HasQueryFilter` loops in OnModelCreating;
   * Drizzle: query wrapper; Ecto: base query helper).
   *
   * Composes additively — N filters become N conjunctively-applied
   * predicates at the storage layer. */
  contextFilters: ExprIR[];
  /** Per-`contextFilters` entry: set when that filter expression is
   * *exactly* one named `criterion` reference — index-aligned with
   * `contextFilters`, `undefined` for composed/anonymous predicates.
   * Mirrors `FindIR.criterionRef` (the predicate itself stays inlined in
   * `contextFilters`, so non-reifying consumers are unaffected).  Backends
   * that reify capability filters consume this — the Hono repository calls
   * the module-level `<name>Criterion` predicate fn instead of re-inlining
   * the body (reified-criteria.md, the anonymous-`filter` row). */
  contextFilterRefs: ({ name: string; args: ExprIR[] } | undefined)[];
  /** Per-`contextFilters` entry: the name of the capability that contributed
   * the filter (e.g. `softDeletable`), or `undefined` for a hand-written /
   * context-level bare filter — index-aligned with `contextFilters`, set by the
   * expander on the spliced `FilterDecl` and threaded through lowering.  This is
   * the provenance the `ignoring <Cap>` bypass surface resolves against: a
   * backend maps a bypassed capability name to the predicate(s) it owns.
   * `contextFilterRefs` and this array always have exactly one slot per
   * `contextFilters` entry; every writer that appends a filter appends both. */
  contextFilterOrigins: (string | undefined)[];
  /** The WRITE-scope predicate an INSTANCE mutation's command load must
   *  satisfy, on top of the read filter the load already reuses on every
   *  backend.  Set by enrichment for a `policy { deny write on X }` carve-out
   *  (the always-false `buildDenyFilter` sentinel), a policy-composed write
   *  scope, and the registry's member read (a write keeps the operating tenant's
   *  row); `undefined` keeps the mutation seam identical to a read. */
  writeScopeFilter?: ExprIR;
}

/** The member is required, so the narrow type is not assignable to the full
 *  one and this is the one cast.  It holds because lowering returns the full
 *  type and enrichment spreads it. */
export const loweredAggregate = (a: AggregateIR): LoweredAggregateIR => a as LoweredAggregateIR;

/** A unique key as lowering builds it. */
export interface LoweredUniqueKeyIR extends UniqueKeyIR {
  /** The fields as written, validated to exist.  An index covers
   *  `uniqueKeyFields` of the key (`src/ir/plan/unique-key.ts`). */
  columns: string[];
}

/** Required, so this casts, as `loweredAggregate` does: lowering returns the
 *  full type and enrichment copies the objects. */
export const loweredUniqueKey = (uk: UniqueKeyIR): LoweredUniqueKeyIR => uk as LoweredUniqueKeyIR;

/** A command as lowering builds it. */
export interface LoweredOperationIR extends OperationIR {
  /** Set only by the frozen view of a change-audited aggregate
   *  (`plan/frozen-change-audit.ts`). */
  audited: boolean;
}

/** Required, so this casts, as `loweredAggregate` does: lowering returns the
 *  full type and enrichment spreads it. */
export const loweredOperation = (op: OperationIR): LoweredOperationIR => op as LoweredOperationIR;

interface Published {
  /** `published` on the declaration: other contexts may use it.  Absent on
   *  a declaration internal to its context.  Read through
   *  `src/ir/plan/published-part.ts`. */
  declaredPublished?: true;
}

export interface LoweredEnumIR extends EnumIR, Published {}
export interface LoweredValueObjectIR extends ValueObjectIR, Published {}
export interface LoweredPayloadIR extends PayloadIR, Published {}

/** Any declaration `published` can open, read with its flag. */
export const loweredPublishable = (
  d: EnumIR | EventIR | PayloadIR | ValueObjectIR,
): (EnumIR | EventIR | PayloadIR | ValueObjectIR) & Published => d;

/** An event as lowering builds it. */
export interface LoweredEventIR extends EventIR, Published {
  /** The capabilities the event carries: its own `is <Cap>` items and every
   *  capability applied to its context (`has multitenancy` applies
   *  `tenantOwned`).  Under `tenancy by`, `tenantOwned` gives the event a tenant
   *  (`eventOrg`). */
  capabilities?: string[];
}

export const loweredEvent = (e: EventIR): LoweredEventIR => e;

/** A resource binding as lowering builds it. */
export interface LoweredDataSourceIR extends DataSourceIR {
  /** A cache resource's `keyPrefix:`.  Read through `src/ir/plan/cache.ts`. */
  keyPrefix?: string;
  /** Cache TTL in seconds (the source's duration literal, converted).
   *  Validator requires storage type to be cache-capable (e.g. redis) when
   *  this is set.  Read through `src/ir/plan/cache.ts`. */
  ttl?: number;
}

export const loweredDataSource = (d: DataSourceIR): LoweredDataSourceIR => d;

/** A fold handler as lowering builds it. */
export interface LoweredProjectionOnIR extends ProjectionOnIR {
  /** The fold body — pure assignments / derivations against the row (`this`).
   *  A target renders `foldSteps` (`src/ir/plan/projection-fold.ts`). */
  statements: StmtIR[];
}

/** Required, so this casts, as `loweredAggregate` does: lowering returns the
 *  full type and enrichment spreads it. */
export const loweredProjectionOn = (h: ProjectionOnIR): LoweredProjectionOnIR =>
  h as LoweredProjectionOnIR;

/** A projection as lowering builds it. */
export interface LoweredProjectionIR extends ProjectionIR {
  /** Query parameters — a query-time projection may be parameterised
   *  (`projection OrdersInRegion(region: string) …`), exactly like a
   *  criterion / retrieval.  Empty for the folded flavor.  A target binds
   *  `projectionQueryParams` (`src/ir/plan/projection-params.ts`). */
  params: ParamIR[];
}

/** Required, so this casts, as `loweredAggregate` does: lowering returns the
 *  full type and enrichment spreads it. */
export const loweredProjection = (p: ProjectionIR): LoweredProjectionIR => p as LoweredProjectionIR;

/** A system as lowering builds it. */
export interface LoweredSystemIR extends DeclaredSystemIR {
  /** The system's role catalogue (`roles { … }`): the roles a principal's
   *  `role` claim may hold.  Absent when the system declares none.  Which
   *  permissions apply is `src/ir/plan/effective-permissions.ts`'s answer. */
  roles?: RoleDeclIR[];
}

export const loweredSystem = (s: DeclaredSystemIR): LoweredSystemIR => s;

// The read gates.  A target renders `findLadder` / `projectionLadder` /
// `instanceLadder` (`src/ir/plan/gate-ladder.ts`).

/** A find as lowering builds it.  Its `requires` is the aggregate's
 *  `policy { read X requires <expr> }` gate, put there by enrichment
 *  (`applyPolicyReadGates`); a find declares no gate of its own. */
export interface LoweredFindIR extends FindIR, ReadGated {}

export function loweredFind(f: FindIR): LoweredFindIR;
export function loweredFind(f: FindIR | undefined): LoweredFindIR | undefined;
export function loweredFind(f: FindIR | undefined): LoweredFindIR | undefined {
  return f;
}

/** A query-time projection's clauses as lowering builds them. */
export interface LoweredProjectionQueryIR extends ProjectionQueryIR, ReadGated {}

export const loweredProjectionQuery = (q: ProjectionQueryIR): LoweredProjectionQueryIR => q;

/** A workflow as lowering builds it. */
export interface LoweredWorkflowIR extends WorkflowIR {
  /** The instance-READ authorization gate — the header `workflow X requires
   *  <expr> { … }` clause.  Evaluated before `GET /workflows/<wf>/instances`
   *  and `.../instances/{id}` run; failure → 403.
   *
   *  Distinct from the command entries' own `requires`, which gate the POSTs:
   *  "who may start this workflow" and "who may read its state" are separate
   *  questions, and conflating them is why the reads had no gate at all.
   *
   *  `currentUser`-only, like the projection and find read gates — the gate
   *  runs before the query, so no instance row is bound yet
   *  (`loom.workflow-gate-not-current-user`). */
  instanceReadGate?: ExprIR;
}

export const loweredWorkflow = (w: WorkflowIR): LoweredWorkflowIR => w;
