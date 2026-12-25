import type { ThrowKindName } from "../../util/intrinsic-matchers.js";
import type { ExprIR } from "./expr.js";
import type {
  ApplyIR,
  ContainmentIR,
  DerivedIR,
  EntityPartIR,
  FieldIR,
  FunctionIR,
  InvariantIR,
  OperationIR,
  UniqueKeyIR,
} from "./members.js";
import type { StmtIR } from "./stmt.js";
import type { SensitivityTags, Sourced } from "./types.js";

/** See {@link AggregateIR.rowScopeSplit}. */
export interface RowScopeSplit {
  /** Absent when no level rule narrows the read. */
  read?: { floor: ExprIR; reach: ExprIR };
  /** The whole write scope.  Absent when no level rule narrows the write. */
  write?: ExprIR;
}

export interface AggregateIR extends Sourced {
  name: string;
  fields: FieldIR[];
  contains: ContainmentIR[];
  derived: DerivedIR[];
  invariants: InvariantIR[];
  /** Uniqueness invariants declared via `unique (...)`
   * (uniqueness-and-indexes.md).  Populated by lowering; empty when the
   * aggregate declares none.  The migrations builder derives a DB unique
   * index (partial under `softDeletable`) from each entry; backends derive
   * the constraint-name → field map for the 23505 → 409 conflict mapping. */
  uniqueKeys: UniqueKeyIR[];
  /** A uniqueness that holds over the rows `where` selects only, as a partial
   *  unique index (`fields` are the aggregate's, `where` the Postgres predicate
   *  over its columns).  Enrichment sets it on the system's membership table: a
   *  tenant holds one ACTIVE membership of a person.  It follows from the
   *  tenancy binding, which an emitter holding one aggregate cannot read. */
  activeUniqueKey?: { fields: readonly string[]; where: string };
  functions: FunctionIR[];
  /** Mutate-kind actions only (the legacy `operation` keyword).
   * `create` / `destroy` actions are intentionally NOT here — they live
   * in `creates` / `destroys` so the ~50 existing operation consumers
   * (route emitters, OpenAPI, page-objects, …) see only mutate-style
   * endpoints. */
  operations: OperationIR[];
  /** `kind: "create"` lifecycle factory actions.  Populated by lowering;
   * empty array when the aggregate declares none.  No backend consumes it
   * yet. */
  creates: OperationIR[];
  /** `kind: "destroy"` lifecycle terminator actions.  Populated by
   * lowering; empty array when none. */
  destroys: OperationIR[];
  parts: EntityPartIR[];
  tests: TestIR[];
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
  /** The tenancy restriction exactly as `tenantOwned` (or the registry
   *  self-scope) declared it — the Floor of the row-scope law
   *  (`src/ir/plan/row-scope.ts`).  Set only where enrichment replaced that
   *  restriction's `contextFilters` slot with the `policy {}` composite, so the
   *  input the composite was built from stays readable. */
  tenancyFloor?: ExprIR;
  /** The tenancy restriction and the write scope in the form a live backend
   *  renders (`rowScopeRestrictions` / `rowScopeWriteGuard` with `split`): the
   *  floor apart from the caller's reach, so `ignoring tenantOwned` drops the
   *  floor alone, and a reach that admits the system principal.  Set where
   *  `policy {}` levels give the aggregate a reach; elsewhere the stored filters
   *  already say all of it. */
  rowScopeSplit?: RowScopeSplit;
  /** The index in `contextFilters` of the caller's reach on an aggregate with
   *  no tenancy restriction whose `policy {}` levels narrow its reads.  Its
   *  floor is every row, so the reach is a filter of its own, with no
   *  provenance: no `ignoring` drops it.  Only a live backend renders one
   *  (`policy:levelWithoutTenant@context`). */
  reachSlot?: number;
  /** Lifecycle stamping rules contributed by `stamp onCreate { ... }`
   * / `stamp onUpdate { ... }` declarations (hand-written or
   * macro-emitted) on the aggregate, plus any propagated from the
   * enclosing context.  Each rule lists field/value pairs to assign
   * at the matching lifecycle event.  Backends iterate this in their
   * per-entity stamping path (.NET: registry-driven
   * SaveChangesInterceptor; Drizzle: insert/update middleware;
   * Ecto: changeset functions).
   *
   * Composes additively — N stamping declarations yield N rule sets
   * concatenated per event. */
  contextStamps: ContextStampIR[];
  /** Save-time preconditions (`precondition onUpdate|onDelete <expr> [else
   * <Error>]`), hand-written on the aggregate, spliced from a capability, or
   * propagated from the enclosing context — inherited first, then own.  Read
   * through `src/ir/plan/save-preconditions.ts`, never directly by a target. */
  savePreconditions: SavePreconditionIR[];
  /** `observe` members: bodies run after the write of their join points, in
   *  the save's transaction.  Read through `src/ir/plan/observers.ts`. */
  observers?: ObserverIR[];
  /** `observe onRead | onDisclose` members of the aggregate itself.  Read
   *  through `src/ir/plan/read-observers.ts`, which adds the context's. */
  readObservers?: ReadObserverIR[];
  /** Typed capabilities this aggregate implements (via `with <Cap>` /
   * `implements <Cap>`, at aggregate or context scope).  Sorted + deduped at
   * lowering time; empty when the aggregate implements none.  Capability
   * application has already spliced the fields/filter/stamp by this point — this
   * is the surviving identity record, consumed by capability-aware emission
   * (marker interfaces `I<Cap>` and the stamp-interceptor dedup —
   * https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/capability-emission-dedup.md) and by tooling
   * (find-implementors). */
  capabilities: readonly string[];
  /** Pointer to the `derived display: string` field, if the
   * aggregate declared one.  Populated by `enrichLoomModel`.
   * When set, `string(aggregate)` and implicit `string + aggregate`
   * compile by lowering to a member access on this derived; when
   * unset, both are validator errors. */
  displayDerived?: DerivedIR;
  /** Pointer to the `derived inspect: string` field; always populated
   * after enrichment (auto-injected by the `defaultInspect()` macro
   * when the user didn't declare one).  Read by the host-language
   * debug-string emitters (TS `toString()`/`util.inspect.custom`,
   * C# `ToString()` override, Elixir `defimpl Inspect`). */
  inspectDerived?: DerivedIR;
  /** Primary truth kind declared on the aggregate's header via the
   * `persistedAs: …` modifier (D-DOCUMENT-AXIS; replaces the former
   * body `persistenceStrategy:` clause).  Values align to the
   * `dataSource` `kind` set — `state` → `kind: state`, `eventLog` →
   * `kind: eventLog` — so `resolve-datasource.ts` is an identity.
   * Omitted in the IR when not declared in source (default `state`);
   * the IR preserves source fidelity for the AST → IR → printer
   * round-trip. */
  persistedAs?: PersistenceStrategy;
  /** Saving shape of the aggregate's read model, as its `kind: state`
   * binding declares it (`shape: { Agg: relational|embedded|document }`).
   * One of three points on the relational↔document spectrum (see
   * {@link SavingShape}).  Omitted when the binding names no shape for it
   * (default `relational`; see {@link effectiveSavingShape}). */
  savingShape?: SavingShape;
  /** Event-fold appliers declared via `apply(e: Event) { … }` members.
   * One per event type the aggregate folds.  Only meaningful on
   * event-sourced aggregates (`persistedAs: eventLog`); the discipline
   * validator (phase ⑦) rejects appliers on state-sourced aggregates and
   * requires a matching applier for every emitted event.  Empty when
   * the aggregate declares none. */
  appliers: ApplyIR[];
  /** Aggregate-inheritance (aggregate-inheritance.md, I1).  `true` for an
   * `abstract aggregate` base — never instantiated, no repository, emits no
   * table of its own.  `false` for ordinary/concrete aggregates. */
  isAbstract: boolean;
  /** Set on a deployable's view of an aggregate (`ir/plan/derived-surface.ts`):
   *  `"unmounted"` when no api the deployable serves covers its context, so
   *  the deployable carries the aggregate's domain code and persistence and
   *  mounts none of its derived REST surface; `{ api }` naming the api whose
   *  surface the derived routes belong to, which is their OpenAPI tag.  Absent
   *  outside a deployable's view. */
  derivedSurface?:
    | "unmounted"
    | { readonly api: string; readonly writtenStarts?: readonly string[] };
  /** Set on a built-in aggregate (`src/util/builtin-aggregates.ts`): the
   *  runtime's own rows, read through the ordinary aggregate surface.  It has
   *  no table of its own, no Loom source, and its operations' effects are the
   *  runtime's.  Present only in a context a live backend hosts. */
  builtin?: true;
  /** Name of the `abstract` base this aggregate `extends`, if any.  Always
   * resolves to an abstract aggregate (enforced by the validator).  Field
   * inheritance into the concrete's `wireShape` is an I2 concern; in I1 this
   * only records the declared relationship. */
  extendsAggregate?: string;
  /** Inheritance table layout declared on the binding's
   * `inheritanceUsing: { Agg: … }` map (D-RENAME).  `sharedTable` = TPH (one
   * table + `kind` discriminator); `ownTable` = TPC (table per concrete).
   * Omitted when not declared; only meaningful on an `abstract` base or an
   * `extends` subtype.
   * A `persistedAs: eventLog` / `shape: document` concrete of a `sharedTable`
   * base is forced to `ownTable` (D-ES-TPH; enforced by the validator). */
  inheritanceUsing?: InheritanceLayout;
}

/** Inheritance table layout — the aggregate-inheritance layout axis
 *  (D-RENAME, amended by D-DOCUMENT-AXIS §4).  Spelled in source as the
 *  `inheritanceUsing: { Agg: sharedTable|ownTable }` binding map entry.
 *    - `sharedTable` — TPH: the whole hierarchy shares one table with a
 *      `kind` discriminator column; `Party id` refs target that base table.
 *    - `ownTable` — TPC: one table per concrete, no base table; bare
 *      `Party id` refs to the base are forbidden (FK target ambiguous). */
export type InheritanceLayout = "sharedTable" | "ownTable";

/** How an aggregate's hierarchy is physically laid out — the saving-shape
 *  axis of D-DOCUMENT-AXIS (orthogonal to {@link PersistenceStrategy},
 *  the truth-kind axis).  Three points on the relational↔document
 *  spectrum:
 *    - `relational` — table-per-entity: root columns + child tables +
 *      join tables.  The default.  Queryable everywhere.
 *    - `embedded` — queryable root row (its scalar / `X id` fields stay
 *      columns) with contained parts folded into JSONB columns; no child
 *      tables.  EF owned-types `.ToJson()`, Drizzle jsonb column, Phoenix
 *      embedded schemas.
 *    - `document` — the whole aggregate (root included) serialised as one
 *      opaque JSONB blob (`id, data, version`); schema-flexible,
 *      load-by-id (Marten-style).  Not every backend supports it (see
 *      `PLATFORM_SAVING_SHAPES` in `util/platform-axes.ts`). */
export type SavingShape = "relational" | "embedded" | "document";

/** The aggregate's primary truth kind.  Named to match the
 *  `dataSource` `kind` vocabulary (`state` / `eventLog`); surfaced in
 *  source as `persistedAs: state|eventLog`. */
export type PersistenceStrategy = "state" | "eventLog";

/** A single stamping rule attached to an aggregate.  Backends
 * dispatch on `event` and emit assignments for the matching
 * lifecycle moment.  Values are arbitrary lowered Loom
 * expressions — `currentUser`, `now()`, constants, derived
 * expressions, etc. — translated by the backend's normal
 * expression renderer. */
export interface ContextStampIR {
  event: "create" | "update";
  assignments: ContextStampAssignmentIR[];
}

/** A save-time precondition: a predicate the store checks atomically with the
 * UPDATE (`event: "update"`) or DELETE (`event: "delete"`) of a row.  Inside
 * `predicate`, a `ref` with `refKind: "persisted"` is the row as stored (typed
 * as the aggregate's entity, so `persisted.f` is an ordinary member access);
 * a bare field / `this.f` is the writer's value.  A failed check answers
 * `error` — the declared `else <Error>`, or the stdlib `ConcurrencyConflict`. */
export interface SavePreconditionIR extends Sourced {
  event: "update" | "delete";
  predicate: ExprIR;
  error: string;
  /** The capability that contributed this precondition (set when the
   *  expander spliced it from a `capability`), else undefined. */
  capabilityOrigin?: string;
}

/** A write join point an `observe` member fires on. */
export type ObserveEventIR = "create" | "update" | "delete";

/** An `observe` member: a body run after the write of a row at one of
 *  `events`, in the same transaction, when `guard` (if any) holds.  Inside the
 *  body and the guard, `this` is the row after the write and a `ref` with
 *  `refKind: "persisted"` is the row before it.  The body may only `emit`,
 *  `let`, `if` and `match` (`loom.observe-body-*`), so it never changes the
 *  host and the order among observers does not matter. */
export interface ObserverIR extends Sourced {
  events: ObserveEventIR[];
  guard?: ExprIR;
  body: StmtIR[];
  /** The capability that contributed this observer, else undefined.  An
   *  `ignoring <Cap>` never drops it. */
  capabilityOrigin?: string;
}

/** A read join point: `read` fires for each row an answer serves, `disclose`
 *  for the `sensitive(…)` fields of it served in clear. */
export type ReadEventIR = "read" | "disclose";

/** An `observe onRead | onDisclose` member: a body run at the response, before
 *  it is sent.  It has no host row: a `ref` with `refKind: "served"` is the row
 *  served (`src/util/observe-ambient.ts`), so one member declared on a context
 *  reaches every shape the context serves.  Read through
 *  `src/ir/plan/read-observers.ts`. */
export interface ReadObserverIR extends Sourced {
  events: ReadEventIR[];
  /** `onDisclose(phi, …)`: only fields carrying one of these tags. */
  tags?: SensitivityTags;
  guard?: ExprIR;
  body: StmtIR[];
  /** The capability that contributed this observer, else undefined. */
  capabilityOrigin?: string;
}

export interface ContextStampAssignmentIR {
  /** Field name on the aggregate that gets stamped.  Must match a
   * declared field (validated when the IR is consumed; an unknown
   * field is a generator-side error). */
  field: string;
  /** Lowered expression whose result is assigned to `field`. */
  value: ExprIR;
  /** The capability that contributed this assignment (set when the expander
   *  spliced it from a `capability`), else undefined.  What an `ignoring` on a
   *  create resolves against. */
  capability?: string;
}

/** The clauses every test block may carry, declared once.  Both are
 *  author-optional: a test with no `verifies` backs no TestCase, and a test
 *  with no `as { … }` runs as the dev-stub principal unchanged. */
export interface TestClauses {
  /** Traceability back-link: the `verifies <TC-id>` clause naming the
   *  TestCase this executable test realises.  Enrichment uses it to mark a
   *  TestCase as backed by an executable test. */
  verifiesTestCase?: string;
  /** The `as { … }` principal the test runs as — the claims it overrides on
   *  the dev-stub principal.  The e2e suite sends it as the dev-stub claims
   *  override for every request of the block. */
  principal?: TestPrincipalIR;
}

export interface TestIR extends Sourced, TestClauses {
  name: string;
  statements: TestStmtIR[];
}

/** A test's declared principal: an ordered claim map keyed by `user { … }`
 *  field name.  Every value is fixed data — a string, or a list of strings
 *  for a `string[]` claim — so each backend renders it as a literal of the
 *  claim's declared type, read off the system's user block. */
export interface TestPrincipalIR extends Sourced {
  claims: TestPrincipalClaimIR[];
}

export interface TestPrincipalClaimIR extends Sourced {
  /** The `user { … }` field the claim sets. */
  name: string;
  value: string | readonly string[] | boolean;
}

export type TestStmtIR =
  | StmtIR
  | { kind: "expect"; expr: ExprIR; source: string }
  /** A bare `as { … }` body line: the statements after it run as this
   *  principal (the dev-stub identity with these claims spread over it),
   *  until the next such line.  Context integration and api e2e tests only
   *  (`loom.test-principal-placement` / `loom.e2e-principal-ui`). */
  | { kind: "principal"; principal: TestPrincipalIR }
  /** An `in { tenant: <seed name>, reason: "…" }` line: the requests after it
   *  operate in that tenant (e2e only).  `tenant` is the registry seed row's `name`. */
  | { kind: "org-context"; org?: string; reason?: string }
  /** `advance 31d` — the runtime's clock moves forward by `ms` (e2e only).
   *  `text` is the authored duration literal. */
  | { kind: "advance"; ms: number; text: string }
  /** A bare `settle` line: wait until every listener has finished, failing on
   *  one that parked (e2e only). */
  | { kind: "settle" }
  /** `expect(settle).toPark()` — settle, and require a parked listener. */
  | { kind: "expect-park" }
  /** `fail send <Record>` — that record's workflow sends fail for the rest of
   *  the block (e2e only). */
  | { kind: "fail-send"; context?: string; record: string }
  | ({
      kind: "expect-throws";
      expr: ExprIR;
      source: string;
      /** `toThrow(<status>)` — the HTTP status of a live rejection, e2e only. */
      status?: number;
      /** `toThrow(<kind>)` — WHICH rung of the domain floor rejected the call,
       *  unit tier only (`loom.e2e-throw-kind-invalid` refuses it in an
       *  e2e body).  Absent for the bare form, which asserts only "it threw"
       *  and therefore cannot tell a deleted `precondition` from the
       *  `invariant` that threw in its place (audit 2026-09-13 F11).
       *  Mutually exclusive with `status` by grammar: the `ThrowKind` slot and
       *  the `CallArg` list are alternatives on the same suffix. */
      throwKind?: ThrowKindName;
      // `origin` (from `Sourced`) is the `expect(...)` statement's own span,
      // present with `throwKind`: an IR-phase diagnostic about the rung
      // points at the assertion that wrote it.
    } & Sourced);
