import type { AstNode } from "langium";
import { AstUtils } from "langium";
import { auditEntryCandidate, isAuditEntryKeyword } from "../../language/builtin-audit-entries.js";
import { contextMembers } from "../../language/builtin-libraries.js";
import { catalogueEntry, permissionRuntimeString } from "../../language/catalogue.js";
import { composedFor } from "../../language/composed-roots.js";
import { foreignContextOf } from "../../language/foreign-context.js";
import type {
  Aggregate,
  BoundedContext,
  Criterion,
  DomainService,
  EntityPart,
  EnumDecl,
  EventDecl,
  Expression,
  FunctionDecl,
  MatchStmt,
  Model,
  PayloadDecl,
  PortDecl,
  PostfixChain,
  Projection,
  Repository,
  Retrieval,
  Statement,
  TypeAtom,
  TypeRef,
  ValueObject,
  Workflow,
} from "../../language/generated/ast.js";
import {
  isActionType,
  isAggregate,
  isBoundedContext,
  isContainment,
  isDerivedProp,
  isDomainService,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isFunctionDecl,
  isIdType,
  isModel,
  isNamedType,
  isNameRef,
  isOperation,
  isPayloadDecl,
  isPortDecl,
  isPrimitiveType,
  isProjection,
  isProperty,
  isSlotType,
  isSystem,
  isValueObject,
  isWorkflow,
} from "../../language/generated/ast.js";
import { localDeclarations } from "../../language/local-decl.js";
import { type AnyOperation, partOperation } from "../../language/operation-decl.js";
import { printExpr } from "../../language/print/index.js";
import { exactDecimalType } from "../../util/exact-decimal.js";
import { PRINCIPAL_REF_MARK, PRINCIPAL_TYPE_NAME } from "../../util/principal.js";
import { canonicalUnion } from "../stdlib/unions.js";
import type {
  EntityDeclKind,
  ExprIR,
  PayloadKind,
  PermissionDeclIR,
  ResourceKind,
  TypeIR,
  UserIR,
} from "../types/loom-ir.js";
import type { Written } from "../types/origin.js";
import type { ApiOperationIR } from "../util/api-surface.js";
import type { RouteOperation } from "../util/route-operations.js";

/** Synthetic entity name used to type the `currentUser` magic
 *  identifier.  Member access on the user shape resolves through
 *  `env.user.fields` rather than the bounded-context namespace, so
 *  the name doesn't collide with any user-declared aggregate / part. */
export const USER_SHAPE_NAME = "__User__";

// ---------------------------------------------------------------------------
// Env
// ---------------------------------------------------------------------------

/** The type of `command` in an `observe` body: a shape the generated
 *  runtime defines (`src/util/observe-ambient.ts`). */
export const COMMAND_TYPE: TypeIR = { kind: "entity", name: "Command", declKind: "synthetic" };

/** The type of `served` in a read observer's body, a shape the generated
 *  runtime defines like `Command`. */
export const SERVED_TYPE: TypeIR = { kind: "entity", name: "Served", declKind: "synthetic" };

/** What a local name in an `Env` is. */
export type LocalKind =
  | "param"
  | "let"
  | "lambda"
  | "match-binding"
  | "row"
  | "persisted"
  | "command"
  | "served";

export interface Env {
  /** The fields whose defaults are being written in, so one that builds its own record
   *  again ends here (`loom.valueobject-recursive`). */
  filling?: ReadonlySet<object>;
  /** The enclosing bounded context.  Undefined for `test e2e` blocks
   * that live at the system level, outside any context. */
  ctx?: BoundedContext;
  /** True while lowering a `ui` member's body (page / component / store /
   *  layout / notification / ui function).
   *
   *  A page body is written in the WALKER STDLIB's vocabulary, and ~55 of those
   *  primitive names are ordinary identifiers — `Money`, `Text`, `Badge`,
   *  `Image`.  A domain `valueObject Money { … }` therefore COLLIDES with the
   *  `Money` formatter primitive, and `lowerBuilderCall` resolving the name
   *  against the value-object index first turned `Money { 10 }` in a page into
   *  a value-object construction: the walker never saw the primitive, and every
   *  page-primitive validator keyed on the CallIR (arity, children, slots)
   *  silently stopped applying to it.  Inside a ui body the primitive wins. */
  ui?: boolean;
  /** True in a `test e2e` body that calls an api: a bare enum value of the
   *  project resolves, and which enum declares it does not matter, since every
   *  enum's value crosses the wire as its name. */
  wireValues?: boolean;
  aggregate?: Aggregate;
  part?: EntityPart;
  valueObject?: ValueObject;
  /** The enclosing `workflow` when lowering a handler body — a workflow is a
   *  state-bearing entity (workflow-and-applier.md A2), so `this` / bare names
   *  resolve against its `Property` state fields. */
  workflow?: Workflow;
  /** The enclosing `projection` when lowering a fold (`on(e: Event)`) body
   *  (projection.md).  A projection row is a state-bearing entity like a
   *  workflow — its `Property` members resolve as `this`-props so `status :=
   *  Shipped` folds into the row.  Mutually exclusive with the others. */
  projection?: Projection;
  locals: Map<
    string,
    {
      kind: LocalKind;
      type: TypeIR;
      /** The name the IR gives this local where it is not the source name
       *  (`body-names.ts`).  The entry is held under both names, so a lookup
       *  by a lowered ref's name finds it too. */
      irName?: string;
      /** The source name of a local that has an `irName`. */
      written?: string;
      /** True when this local holds a repository union-find result — an
       *  absence-shaped runtime value (bare aggregate-or-absent, never the
       *  tagged wire; payloads.md §Union finds).  Read by the variant-match
       *  lowering to stamp `subjectShape: "absence"` on matches over it. */
      absenceUnion?: boolean;
      /** Set on a local that refers to a contained part: the containments from the aggregate
       *  down to it (`lower-part-write.ts`). */
      partPath?: readonly string[];
      /** Set on the local a workflow / handler body binds an error-carrying
       *  mutating call's result to (`let r = a.withdraw(x)` whose result has an
       *  `error` variant).  `saves` are the aggregates the call mutated; a
       *  statement `match` over the local saves them at the end of each arm
       *  that is not an error variant.  `errorVariants` are the result's error
       *  wire tags, so an `else` arm can tell what it covers. */
      resultGuard?: ResultGuard;
    }
  >;
  /** System-wide user-claim shape — the lowered `user { ... }` block.
   *  Threaded down by the lowering structure layer so every
   *  expression context (operation / workflow / test) can
   *  resolve the magic `currentUser` identifier.  Undefined for
   *  systems / loose contexts that don't declare a user block. */
  user?: UserIR;
  /** Bare-name → already-lowered-ExprIR substitutions for absence-shaped
   *  variant-match bindings (loom-ir.ts `subjectShape`): the binding is an
   *  alias of the (narrowed) subject on every backend — there is no separate
   *  variant carrier to bind at runtime — so a reference to it lowers
   *  directly to a subject ref typed at the matched variant.  Consulted in
   *  `resolveNameRef` before the ordinary local lookup.  Undefined outside
   *  an absence-match arm. */
  refAliases?: Map<string, ExprIR>;
  /** The optional `of T as <alias>` binder on a `criterion` — the author's
   *  chosen name for the candidate (read-path-architecture.md, "Aligned with
   *  criterion").  Set while lowering a criterion body (declaration or inline)
   *  whose candidate is aliased; a bare reference to it resolves EXACTLY like
   *  `this` (same candidate aggregate), so `o.region` lowers byte-identically
   *  to `this.region` / bare `region` and stays SQL-queryable.  `this`/bare
   *  remains the default; undefined when no alias is declared. */
  candidateAlias?: string;
  /** Active criterion-parameter substitutions, set only while inlining
   *  a `criterion` body at a use site (see `inlineCriterion` in
   *  lower-expr.ts).  Maps each parameter name to the caller's already-
   *  lowered argument expression; a bare reference to the parameter in
   *  the body resolves directly to that expression.  Undefined outside a
   *  criterion inline. */
  criterionArgs?: Map<string, ExprIR>;
  /** Names of the criteria currently being inlined, outermost first.
   *  Guards against `criterion A = B` / `criterion B = A` cycles — a
   *  reference to a name already on the stack is left unresolved for the
   *  validator (`loom.criterion-cycle`) to report. */
  criterionStack?: string[];
  /** Module-scoped permission catalogue — populated when the
   *  enclosing context lives inside a module that declares one or
   *  more `permissions { ... }` blocks.  Drives resolution of the
   *  magic `permissions.<name>` identifier in expression bodies.
   *  Loose contexts (no enclosing module) leave it undefined; the
   *  validator surfaces a friendly diagnostic for any
   *  `permissions.X` reference there. */
  modulePermissions?: PermissionDeclIR[];
  /** Resources in scope for the enclosing context — `resource X { for:
   *  <thisCtx>, kind, … }` declarations, keyed by name to their infra
   *  kind.  Drives resolution of an ambient resource handle
   *  (`files.put(...)`) in workflow bodies.  Undefined / empty
   *  outside a context or when none are declared for it. */
  resources?: Map<string, ResourceKind>;
  /** For each in-system api-bound resource in scope, the `api` it binds
   *  (M-T4.8) — resource name → api name.  A `.op(...)` call on such a handle
   *  resolves against that api's operation set (the ambient `apiOperations`
   *  index) instead of the closed per-kind verb registry, and lowers to a
   *  TYPED `remote-api-op` rather than the untyped `get`/`post`.  Undefined
   *  when no resource in scope binds an api. */
  resourceApis?: Map<string, string>;
  /** The variants of the enclosing operation's `or`-union return type
   *  (exception-less.md, producer).  Set while lowering a union-returning
   *  operation body so a `return <expr>` can tag its value with the matching
   *  variant.  Undefined for mutation operations / non-operation bodies. */
  returnVariants?: TypeIR[];
  /** Named page/component `action`s in scope, keyed by name to the action's
   *  single declared payload param type (`undefined` ⇒ nullary action).  Set
   *  only while lowering a page/component body (named-actions-and-stores.md,
   *  Proposal A Stage 1) so a bare handler-arg reference (`onSubmit: next`)
   *  resolves to a fully-typed `action-ref` ExprIR.  Undefined elsewhere. */
  actions?: Map<string, { paramType?: TypeIR }>;
  /** The ROW element type bound by the enclosing row-shaped walker primitive
   *  (`For { each: … }`, `Table { rows: … }`, `DataGrid { rows: … }`).  A
   *  page-body lambda has no declared parameter type, so without this the
   *  bare-lambda path types its parameter at the `string` placeholder and a
   *  member read off it (`o.qty`) types as `string` too — which makes
   *  `o.qty + 1` select implicit STRING CONCATENATION in `binaryResultType`
   *  and emit `o.qty + String(1)` (`"51"` for qty=5).  Set on the child env of
   *  those primitives so every lambda in the subtree — the item lambda, a
   *  `Table { onRowClick: r => … }`, a nested `Column { field: r => … }` —
   *  binds its parameter at the real element type.  Undefined outside one. */
  rowElem?: TypeIR;
  /** Set while lowering DOMAIN-LOGIC bodies (invariant / derived / function /
   *  operation), where `this.<prop>` is an ordinary property read and lowers to
   *  the same `this-prop` / `this-derived` ref as the bare spelling.  Unset in
   *  query positions (`find` where, `filter`, criterion, projection) and page
   *  bodies, whose consumers root a column path at `member(this, …)`. */
  thisPropRead?: boolean;
  /** Stores in scope while lowering any page/component/store body — keyed by
   *  store name to its field types + action param types (named-actions-and-
   *  stores.md §3, Stage 5).  Drives dotted-name resolution so `Cart.lines`
   *  lowers to a `store-field` ref and `Cart.clear()` to a `store-action`
   *  call, both carrying the store name (the IR stays fully resolved — no
   *  emitter re-resolution).  Set on every body env in a ui that declares
   *  ≥1 store; undefined elsewhere. */
  stores?: Map<
    string,
    { fields: Map<string, TypeIR>; actions: Map<string, { paramType?: TypeIR }> }
  >;
  /** A page's `use <name> = <Api>.<read>(…)` handles, keyed by name to the
   *  lowered read: a reference to the name is that read, so the handle's
   *  `.data` / `.isLoading` / `.error` are the read's own. */
  uses?: ReadonlyMap<string, ExprIR>;
  /** Repositories visible to a `domainService` operation body, keyed by name
   *  (domain-services.md rev. 4, the `reading` tier).  Set ONLY while lowering
   *  a domain-service operation, so a recognised repository READ
   *  (`Accounts.byHolder(h)` / `Repo.find/findAll/run`) lowers to a fully
   *  resolved `repo-read` Call (`callKind: "repo-read"`) instead of an
   *  unresolved `method-call`.  Undefined everywhere else — workflow bodies
   *  recognise repo reads through their own statement lowerer, never this. */
  serviceRepos?: Map<string, Repository>;
  /** Repository reads of a workflow / handler body hoisted into a synthesized
   *  `let` ahead of their statement (`hoist-reads.ts`), keyed by the source
   *  chain the read heads, to the local that holds the read's value.  The
   *  chain lowers as that local plus the suffixes after the read. */
  hoistedReads?: ReadonlyMap<PostfixChain, string>;
  /** Every local name a workflow / handler body declares or has hoisted so
   *  far — shared (one mutable set) by the whole body, so a hoisted read's
   *  local never repeats a name another block of the same body declares
   *  (C# refuses the shadowing). */
  bodyNames?: Set<string>;
  /** The bindings of a workflow / handler body the IR names otherwise than the
   *  source does, by the declaring node (`body-names.ts`). */
  renamed?: ReadonlyMap<AstNode, string>;
  /** In a body that answers from the branches of its last statement: the env
   *  each branch ends in, by its statement list.  Shared by the whole body. */
  branchEnvs?: Map<readonly Statement[], Env>;
  /** The local that holds the subject of a `match` over an enum value whose
   *  branches answer the body (`bindEnumSubject`, `lower-workflow.ts`). */
  matchSubjects?: ReadonlyMap<MatchStmt, ExprIR>;
}

export function newEnv(
  ctx: BoundedContext,
  user?: UserIR,
  modulePermissions?: PermissionDeclIR[],
  resources?: Map<string, ResourceKind>,
): Env {
  return { ctx, locals: new Map(), user, modulePermissions, resources };
}

/** See the `resultGuard` field of an `Env` local. */
export interface ResultGuard {
  saves: { name: string; aggName: string; repoName: string }[];
  errorVariants: string[];
}

export function withLocal(
  env: Env,
  name: string,
  kind: LocalKind,
  type: TypeIR,
  opts?: {
    absenceUnion?: boolean;
    resultGuard?: ResultGuard;
    irName?: string;
    partPath?: readonly string[];
  },
): Env {
  const next = new Map(env.locals);
  const local = {
    kind,
    type,
    ...(opts?.absenceUnion ? { absenceUnion: true } : {}),
    ...(opts?.resultGuard ? { resultGuard: opts.resultGuard } : {}),
    ...(opts?.partPath ? { partPath: opts.partPath } : {}),
  };
  const irName = opts?.irName;
  if (irName && irName !== name) {
    next.set(irName, { ...local, written: name });
    next.set(name, { ...local, irName, written: name });
  } else {
    next.set(name, local);
  }
  return { ...env, locals: next };
}

/** The written name to carry beside the IR name of the binding `name` names, where the
 *  two differ (`Written`). */
export function writtenOf(env: Env, name: string): Written {
  const written = env.locals.get(name)?.written;
  return written === undefined ? {} : { written };
}

/** The IR name of the binding the source calls `name`. */
export function irNameOf(env: Env, name: string): string {
  return env.locals.get(name)?.irName ?? name;
}

export function inAggregate(env: Env, agg: Aggregate): Env {
  return { ...env, aggregate: agg, part: undefined, valueObject: undefined };
}

export function inPart(env: Env, agg: Aggregate, part: EntityPart): Env {
  return { ...env, aggregate: agg, part, valueObject: undefined };
}

export function inValueObject(env: Env, vo: ValueObject): Env {
  return { ...env, valueObject: vo, aggregate: undefined, part: undefined };
}

/** Bind `this` to a workflow's state inside a handler body.  Distinct from an
 *  aggregate `this` only in that the owner is a `Workflow`; `Property` members
 *  resolve identically (workflow-and-applier.md A2). */
export function inWorkflow(env: Env, wf: Workflow): Env {
  return {
    ...env,
    workflow: wf,
    projection: undefined,
    aggregate: undefined,
    part: undefined,
    valueObject: undefined,
  };
}

/** Bind `this` to a projection's state inside a fold body (projection.md).
 *  Distinct from a workflow `this` only in that the owner is a `Projection`;
 *  `Property` members are accessible as `this`-props exactly the same way. */
export function inProjection(env: Env, proj: Projection): Env {
  return {
    ...env,
    projection: proj,
    workflow: undefined,
    aggregate: undefined,
    part: undefined,
    valueObject: undefined,
  };
}

export interface ScopeCandidate {
  name: string;
  kind:
    | "current-user"
    | "param"
    | "let"
    | "lambda"
    | "match-binding"
    | "row"
    | "persisted"
    | "command"
    | "served"
    | "property"
    | "derived"
    | "helper-fn"
    | "enum-value";
}

/** Enumerate the names resolvable as a bare `NameRef` in `env` — the
 *  enumeration counterpart to `resolveNameRef` below.  Drives scope-aware name
 *  suggestions in tooling (the web model builder's expression editor) so the
 *  in-scope rules live in one place.  Order follows resolution precedence
 *  (currentUser → locals → properties/containments/derived/helpers → enum
 *  values); the first occurrence of a name wins, mirroring shadowing. */
export function inScopeNames(env: Env): ScopeCandidate[] {
  const out: ScopeCandidate[] = [];
  const seen = new Set<string>();
  const add = (name: string, kind: ScopeCandidate["kind"]): void => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push({ name, kind });
  };
  if (env.user) add("currentUser", "current-user");
  for (const [name, info] of env.locals) add(name, info.kind);
  const owner = env.part ?? env.aggregate ?? env.valueObject;
  if (owner) {
    for (const m of owner.members) {
      if (isProperty(m) || isContainment(m)) add(m.name, "property");
      else if (isDerivedProp(m)) add(m.name, "derived");
      else if (isFunctionDecl(m)) add(m.name, "helper-fn");
    }
  }
  if (env.ctx) {
    for (const m of contextMembers(env.ctx)) {
      if (isEnumDecl(m)) for (const v of m.values) add(v.name, "enum-value");
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Project-global name → decl index for the ambient shared kernel.
 *
 *  `lowerProject` collects every root / cross-context value object, enum and
 *  entity across the whole import graph once and installs it here before any
 *  body is lowered.  It backstops the `findXByName` lookups below, which only
 *  see the current context + same-document root: a declaration that lives in
 *  a *sibling document* — e.g. a `shared/` kernel `Money` VO referenced by a
 *  `crud` update param, or by its own `plus` function returning a `Money
 *  { … }` literal — isn't reachable env-locally, so a NamedType param
 *  collapses to `string` and a VO literal lowers to a `free` call (missing
 *  `new`).  Env-local resolution still wins first; this is a cross-document
 *  fallback only.  First declaration wins on a name collision (the validator
 *  owns the ambiguity diagnostic). */
export interface AmbientDeclIndex {
  valueObjects: ReadonlyMap<string, ValueObject>;
  enums: ReadonlyMap<string, EnumDecl>;
  entities: ReadonlyMap<string, Aggregate | EntityPart>;
  /** Project-global `domainService` declarations — a member call
   *  `Pricing.quote(...)` resolves its receiver here when the service is
   *  declared in a sibling context (domain-services.md). */
  domainServices: ReadonlyMap<string, DomainService>;
  /** Every context of the project by name: the home of a type that carries
   *  its declaring context. */
  contexts: ReadonlyMap<string, BoundedContext>;
  /** Project-global `projection` declarations (M-T5.33).  Widened for the same
   *  reason aggregates are (`indexAggregatesDeep`, lower.ts): a PAGE BODY
   *  reading `<apiHandle>.<Projection>` has no context in scope, so the
   *  projection it NAMES is the only handle on the read's row type — and on
   *  the member types inside the `data:` lambda that binds it.
   *
   *  Safe to widen where the value-object / enum / domainService halves are
   *  not: those are consulted by BARE-NAME resolution in a page body, where a
   *  user declaration would shadow a same-named walker primitive.  This map is
   *  read only from positions that have already established "this names a
   *  projection" — the `of:` read chain and `memberTypeOn`'s entity arm for a
   *  type minted from that chain — never to decide what a bare builder name
   *  means. */
  projections: ReadonlyMap<string, Projection>;
  /** Operation set of every `api` some `resource { kind: api, use: <Api> }`
   *  binds, keyed by api name (M-T4.8).  Populated by the structural pre-pass
   *  in `lowerModel`: the target contexts are lowered STRUCTURALLY first (no
   *  enrichment, result discarded) purely so `deriveContextOperations` can run
   *  on them, because a typed remote call must know its result type at the
   *  moment `let o = orders.getById(id)` lowers — one statement before `o.code`
   *  needs it.  Only contexts behind a bound api are pre-lowered; a system
   *  with no api-bound resource never enters the pre-pass. */
  apiOperations: ReadonlyMap<string, readonly ApiOperationIR[]>;
  /** The operations a bound api's explicit `route` entries expose, keyed by api name: what a
   *  page's `<Api>.<handler>(…)` resolves against beside `apiOperations`. */
  apiRouteOperations: ReadonlyMap<string, readonly RouteOperation[]>;
}
let ambientDeclIndex: AmbientDeclIndex = {
  valueObjects: new Map(),
  enums: new Map(),
  entities: new Map(),
  domainServices: new Map(),
  contexts: new Map(),
  projections: new Map(),
  apiOperations: new Map(),
  apiRouteOperations: new Map(),
};

/** The operation set of a bound `api`, or undefined when the name isn't one
 *  the pre-pass indexed (not bound by any resource, or unresolvable). */
export function findApiOperations(apiName: string): readonly ApiOperationIR[] | undefined {
  return ambientDeclIndex.apiOperations.get(apiName);
}

/** The explicit-route operation `operationId` of a bound `api`, or undefined. */
export function findApiRouteOperation(
  apiName: string,
  operationId: string,
): RouteOperation | undefined {
  return ambientDeclIndex.apiRouteOperations.get(apiName)?.find((o) => o.id === operationId);
}

export function setAmbientDeclIndex(index: AmbientDeclIndex): void {
  ambientDeclIndex = index;
}

/** `env` as the home of what `type` names reads names: a type of another context
 *  is looked up in the context it carries, any other in `env`'s own. */
export function homeEnv(env: Env, type: TypeIR): Env {
  const context = "context" in type ? type.context : undefined;
  const ctx = context === undefined ? undefined : ambientDeclIndex.contexts.get(context);
  return ctx ? { ...env, ctx } : env;
}

/** Where the name `written` is looked up, and the name to look for: `Context.Name` in
 *  that context, a bare one from `env`. */
export function writtenIn(env: Env, written: string): [Env, string] {
  const dot = written.indexOf(".");
  if (dot < 0) return [env, written];
  const ctx = ambientDeclIndex.contexts.get(written.slice(0, dot));
  return [ctx ? { ...env, ctx } : env, written.slice(dot + 1)];
}

/** Resolve a `domainService` by name — env-local context members first,
 *  then the project-global ambient index (cross-context). */
export function findDomainServiceByName(env: Env, name: string): DomainService | undefined {
  if (env.ctx) {
    for (const m of contextMembers(env.ctx)) {
      if (isDomainService(m) && m.name === name) return m;
    }
  }
  if (declaresLocally(env, name)) return undefined;
  return ambientDeclIndex.domainServices.get(name);
}

/** The `port` of this name declared in the body's own context.  A port belongs
 *  to one context, and only that context's bodies call it. */
export function findPortByName(env: Env, name: string): PortDecl | undefined {
  if (!env.ctx) return undefined;
  for (const m of contextMembers(env.ctx)) {
    if (isPortDecl(m) && m.name === name) return m;
  }
  return undefined;
}

/** Where a type is lowered to: the context whose code reads it.  A lowering with
 *  an env reads in that env's context, one without in the context the reference is
 *  written in. */
function readerOf(t: TypeRef | TypeAtom, reader: Env | undefined): BoundedContext | undefined {
  return reader ? reader.ctx : AstUtils.getContainerOfType(t, isBoundedContext);
}

/** `reader` is the env whose code reads the type, where that is not the env its
 *  names are looked up in. */
export function lowerType(t: TypeRef | undefined, env?: Env, reader = env): TypeIR {
  if (!t) return { kind: "primitive", name: "string" };
  const head = lowerAtom(t, env, reader);
  // Anonymous `or` union (P4): the head atom plus each `or`-alternative atom.
  // `or` binds looser than the postfix ctors / array / optional (all folded
  // inside `lowerAtom`), so `string or int option` is `union[string, int
  // option]`.  Programmatically built TypeRef nodes may omit `alternatives`.
  const alts = (t.alternatives ?? []) as TypeAtom[];
  if (alts.length === 0) return head;
  return canonicalUnion([head, ...alts.map((a) => lowerAtom(a, env, reader))]);
}

/** Lower one type atom — `base` plus the postfix constructor / array /
 *  optional markers (shared by a `TypeRef` head and each `or`-alternative /
 *  named-union `TypeAtom`).  Folds the postfix generic constructors
 *  left-to-right (P3).  Array/optional stay outermost so `customer paged[]` is array-of-(paged
 *  customer). */
export function lowerAtom(t: TypeRef | TypeAtom, env?: Env, reader = env): TypeIR {
  let inner = lowerBase(t, env, reader);
  for (const ctor of t.ctors ?? []) {
    inner = { kind: "genericInstance", ctor, arg: inner };
  }
  if (t.array) inner = { kind: "array", element: inner };
  if (t.optional) inner = { kind: "optional", inner };
  return inner;
}

function lowerBase(t: TypeRef | TypeAtom, env?: Env, reader = env): TypeIR {
  const base = t.base;
  const from = (decl: AstNode | undefined) => foreignContextOf(decl, readerOf(t, reader));
  if (isPrimitiveType(base))
    return base.name === "bytes" && base.max !== undefined
      ? { kind: "primitive", name: "bytes", max: base.max }
      : { kind: "primitive", ...exactDecimalType(base) };
  if (isSlotType(base)) return { kind: "slot" };
  if (isActionType(base)) {
    return base.arg
      ? { kind: "action", arg: lowerType(base.arg, env, reader) }
      : { kind: "action" };
  }
  if (isIdType(base)) {
    const target = base.target?.ref;
    // `User id` — the authentication PRINCIPAL's id, not a domain aggregate.
    // The `timestamped` / `attributed` capability's `createdBy/updatedBy: User id` (and any
    // hand-written `User id`) names the principal, which has no `aggregate User`
    // declaration and thus no `UserId` strong-id class.  Lower it to the
    // principal's declared id scalar (`user { id: <type> }`) as a plain
    // primitive so the field, the `currentUser` stamp, and the wire all agree —
    // otherwise a phantom `UserId` wrapper dangles on every backend.  Only an
    // unresolved ref reaches here, and only when the context declares no
    // aggregate of that name: a macro-built `User id` has no `$refNode`, so it
    // stays unresolved even when an `aggregate User` is in scope, and then it
    // names that aggregate — unless it is marked as the principal's
    // (`auditable`'s `createdBy`/`updatedBy`), which it stays either way.
    if (
      env?.user &&
      base.target?.$refText === PRINCIPAL_TYPE_NAME &&
      (PRINCIPAL_REF_MARK in base ||
        (!target &&
          !(env.ctx?.members ?? []).some((m) => isAggregate(m) && m.name === PRINCIPAL_TYPE_NAME)))
    ) {
      const principalId = env.user.fields.find((f) => f.name === "id")?.type;
      if (principalId) return principalId;
    }
    // Macro-emitted references can lack a `$refNode`, which causes
    // Langium's default Linker to skip resolution silently — `ref`
    // stays undefined even when the target exists in scope.  Fall
    // back to the reference text so the IR still names the target;
    // downstream generators pick up the right `<Name>Id` symbol.
    // Tracked separately from the "genuinely unresolved" case
    // because the text is authoritative for synthesised refs.
    const written = base.target?.$refText ?? "Unknown";
    // Such a reference to another context's aggregate still carries its context.
    const here = AstUtils.getContainerOfType(t, isBoundedContext) ?? env?.ctx;
    const [home, name] = writtenIn({ ctx: here, locals: new Map() }, written);
    const declared = target ?? findEntityByName(home, name);
    return { kind: "id", targetName: declared?.name ?? name, ...from(declared) };
  }
  if (isNamedType(base)) {
    const target = base.target?.ref;
    if (target) {
      if (isEnumDecl(target)) return { kind: "enum", name: target.name, ...from(target) };
      if (isValueObject(target)) return { kind: "valueobject", name: target.name, ...from(target) };
      // Aggregates, parts, payload-family records (an event or payload as a
      // workflow command param type — `create(e: PaymentReceived) by …`) and a
      // workflow `create` naming its own workflow as its result
      // (`create(…): Fulfillment`) are named records; member access
      // (`e.field`) type-resolves through the `find*ByName` lookups in
      // lower-expr.
      if (
        isAggregate(target) ||
        isEntityPart(target) ||
        isEventDecl(target) ||
        isPayloadDecl(target) ||
        isWorkflow(target) ||
        isProjection(target)
      ) {
        return { ...entityTypeOf(target), ...from(target) };
      }
    }
    // Macro-emitted reference without a `$refNode` — Langium's default
    // Linker skips it silently (same hazard the IdType branch handles
    // above), so `ref` stays undefined even though the decl is in scope.
    // Resolve the reference text against the lowering env so a synthesised
    // param keeps its value-object / enum type instead of collapsing to
    // `string` (the bug that broke `crud` update params on VO/enum
    // fields).
    // The `findXByName` lookups consult the project-global ambient decl
    // index as a final fallback, so a macro-emitted param typed by a
    // sibling-document shared-kernel VO / enum still resolves here instead
    // of collapsing to `string`.
    const written = base.target?.$refText;
    if (written && env) {
      const [home, refText] = writtenIn(env, written);
      const vo = findValueObjectByName(home, refText);
      if (vo) return { kind: "valueobject", name: refText, ...from(vo) };
      const enumDecl = findEnumByName(home, refText);
      if (enumDecl) return { kind: "enum", name: refText, ...from(enumDecl) };
      const record =
        findEntityByName(home, refText) ??
        findEventByName(home, refText) ??
        findPayloadByName(home, refText) ??
        findProjectionByName(home, refText);
      if (record) return { ...entityTypeOf(record), ...from(record) };
    }
    return { kind: "primitive", name: "string" };
  }
  return { kind: "primitive", name: "string" };
}

/** The `entity` `TypeIR` naming a record declaration, with the declaration
 *  kind resolved here so no consumer looks the name up again. */
/** What a variant `match` over a value of type `t` chooses between: a named union
 *  (`payload Change = Add or Drop`) matches as its spelled-out variants do. */
export function matchedType(t: TypeIR | undefined, env: Env): TypeIR | undefined {
  if (t?.kind !== "entity") return t;
  const variants = findPayloadByName(homeEnv(env, t), t.name)?.variants ?? [];
  return variants.length > 0
    ? { kind: "union", variants: variants.map((v) => lowerAtom(v, homeEnv(env, t), env)) }
    : t;
}

export function entityTypeOf(
  decl: Aggregate | EntityPart | EventDecl | PayloadDecl | Workflow | Projection,
): Extract<TypeIR, { kind: "entity" }> {
  return { kind: "entity", name: decl.name, declKind: entityDeclKindOf(decl) };
}

function entityDeclKindOf(
  decl: Aggregate | EntityPart | EventDecl | PayloadDecl | Workflow | Projection,
): EntityDeclKind {
  if (isAggregate(decl)) return "aggregate";
  if (isEntityPart(decl)) return "part";
  if (isEventDecl(decl)) return "event";
  if (isPayloadDecl(decl)) return decl.kind as PayloadKind;
  if (isWorkflow(decl)) return "workflow";
  return "projection";
}

// ---------------------------------------------------------------------------
// Name lookups
// ---------------------------------------------------------------------------

/** The body's own context declares `name`, so a lookup for another kind must
 *  not reach past it to a declaration elsewhere (`local-decl.ts`). */
function declaresLocally(env: Env, name: string): boolean {
  return localDeclarations(env.ctx, name).length > 0;
}

export function findEntityByName(env: Env, name: string): Aggregate | EntityPart | undefined {
  if (env.ctx) {
    for (const m of contextMembers(env.ctx)) {
      if (isAggregate(m)) {
        if (m.name === name) return m;
        for (const inner of m.members) {
          if (isEntityPart(inner) && inner.name === name) return inner;
        }
      }
    }
  }
  if (declaresLocally(env, name)) return undefined;
  return ambientDeclIndex.entities.get(name);
}

/** The candidate of a criterion's or retrieval's `of <T>`: its type, and the
 *  aggregate when `T` is one.  The `AuditEntry` keyword names the built-in
 *  aggregate in this position; every other type lowers as written. */
export function lowerCandidate(
  env: Env,
  owner: Criterion | Retrieval,
): { type: TypeIR; aggregate?: Aggregate } {
  if (isAuditEntryKeyword(owner.target)) {
    const agg = auditEntryCandidate(owner);
    if (agg) return { type: entityTypeOf(agg), aggregate: agg };
  }
  const type = lowerType(owner.target);
  const found =
    type.kind === "entity" ? findEntityByName(homeEnv(env, type), type.name) : undefined;
  return { type, aggregate: found && isAggregate(found) ? found : undefined };
}

export function findValueObjectByName(env: Env, name: string): ValueObject | undefined {
  if (env.ctx) {
    for (const m of contextMembers(env.ctx)) {
      if (isValueObject(m) && m.name === name) return m;
    }
    if (declaresLocally(env, name)) return undefined;
    // Fall back to root-level value objects declared at the top of the same
    // document (the ambient shared kernel: `valueobject` outside any
    // context).  Without this, a root VO constructed by name in an
    // operation body lowers to a "free" call instead of a value-object ctor.
    const model = AstUtils.getContainerOfType(env.ctx, isModel) as Model | undefined;
    if (model) {
      for (const m of model.members) {
        if (isValueObject(m) && m.name === name) return m;
      }
    }
  }
  // Final fallback: a cross-document shared-kernel VO (the env-local lookups
  // above only see the current context + same-document root).  Also covers a
  // root VO whose own function body constructs itself (`Money { … }` inside
  // `Money.plus`), lowered with no `env.ctx` at all.
  return ambientDeclIndex.valueObjects.get(name);
}

/** Look up a context-level `workflow` declaration by name.  Workflows are
 *  state-bearing entities (workflow-and-applier.md A2): their `Property`
 *  members are accessible as `this`-props inside handler bodies, and a
 *  `this`/correlation reference types as `{ kind: "entity", name }` resolved
 *  back through this lookup — mirroring `findEventByName`/`memberOnEvent`. */
export function findWorkflowByName(env: Env, name: string): Workflow | undefined {
  if (!env.ctx) return undefined;
  for (const m of env.ctx.members) {
    if (isWorkflow(m) && m.name === name) return m;
  }
  return undefined;
}

/** Look up a context-level `enum` declaration by name.  Used by the
 *  env-aware NamedType fallback when a macro-emitted reference (e.g.
 *  `crud`'s update params) lacks a `$refNode` and the Langium linker
 *  left `ref` undefined. */
export function findEnumByName(env: Env, name: string): EnumDecl | undefined {
  if (env.ctx) {
    for (const m of contextMembers(env.ctx)) {
      if (isEnumDecl(m) && m.name === name) return m;
    }
  }
  if (declaresLocally(env, name)) return undefined;
  return ambientDeclIndex.enums.get(name);
}

/** The ambient `enum` whose VALUE set contains `valueName`, or undefined —
 *  the value-keyed view of the same index `findEnumByName` reads by enum name.
 *
 *  Used for a body that has NO enclosing `ctx` to resolve against but is still
 *  domain-aware: a `ui` page / component / store body sits at the system level
 *  yet reads aggregates whose enum-typed fields it compares against bare member
 *  names (`o.vis == Public`).  Insertion order (= first declaration) wins on a
 *  value-name collision across enums, matching every other ambient index here;
 *  the value's WIRE form is the bare member name on every target, so a
 *  collision picks a different `enumName` but never a different emitted value.
 *
 *  Reach: `lowerProject` builds this index by walking `members`, and a
 *  `subdomain` holds its contexts in `contexts`, so an enum nested in
 *  `subdomain { context { … } }` is NOT here.  The ui-body caller in
 *  lower-expr.ts therefore consults its own document-wide index first and uses
 *  this only as the cross-document fallback. */
export function findAmbientEnumForValue(valueName: string): EnumDecl | undefined {
  for (const e of ambientDeclIndex.enums.values()) {
    if (e.values.some((v) => v.name === valueName)) return e;
  }
  return undefined;
}

/** Look up a context-level `event` declaration by name.  Used to
 *  type-resolve member access on an applier's event parameter
 *  (`apply(e: OrderPlaced) { … e.field … }`) — the param is the event's
 *  `entity` record, and member typing falls back to this lookup when the
 *  name isn't an aggregate / entity part. */
export function findEventByName(env: Env, name: string): EventDecl | undefined {
  if (!env.ctx) return undefined;
  for (const m of env.ctx.members) {
    if (isEventDecl(m) && m.name === name) return m;
  }
  if (declaresLocally(env, name)) return undefined;
  // Cross-context reactors (M-T4.4): `on(e: X)` / projection folds resolve
  // events system-wide (the ddd-scope arm mirroring `timerSource for:`), so
  // member typing must reach the same declarations — a local event shadows
  // (checked above), else walk the enclosing system's other contexts.
  let node: AstNode | undefined = env.ctx.$container;
  while (node && !isSystem(node)) node = node.$container;
  return node ? systemEvents(node).get(name) : undefined;
}

/** Every event of a system by name, the first declaration winning.  Indexed
 *  once per system: a type reference that names no local declaration asks, and
 *  walking the whole tree each time dominates lowering a large model. */
const eventsBySystem = new WeakMap<AstNode, ReadonlyMap<string, EventDecl>>();
function systemEvents(system: AstNode): ReadonlyMap<string, EventDecl> {
  let index = eventsBySystem.get(system);
  if (!index) {
    const built = new Map<string, EventDecl>();
    for (const found of AstUtils.streamAllContents(system).filter(isEventDecl)) {
      if (!built.has(found.name)) built.set(found.name, found);
    }
    eventsBySystem.set(system, built);
    index = built;
  }
  return index;
}

/** Look up a context-level `payload` declaration (payload / command / query /
 *  response / error) by name.  The transport-layer twin of `findEventByName`:
 *  member typing on a workflow command param (`create(c: SettleOrder) { …
 *  c.field … }`) resolves the param's `entity` marker back to the payload's
 *  flat field set through this lookup. */
/** A projection of the lowering context, by name — the read a macro-emitted
 *  handler's return type names (`ListTotals(): Totals[]`). */
function findProjectionByName(env: Env, name: string): Projection | undefined {
  if (!env.ctx) return undefined;
  for (const m of contextMembers(env.ctx)) {
    if (isProjection(m) && m.name === name) return m;
  }
  return undefined;
}

export function findPayloadByName(env: Env, name: string): PayloadDecl | undefined {
  if (env.ctx) {
    for (const m of contextMembers(env.ctx)) {
      if (isPayloadDecl(m) && m.name === name) return m;
    }
  }
  if (declaresLocally(env, name)) return undefined;
  // Ambient root-level payloads (exception-less.md A1): a context-local payload
  // shadows (checked first above), else fall back to a file-scope `payload`/
  // `error` at the root of this file or of one it imports.
  const root = env.ctx ? AstUtils.findRootNode(env.ctx) : undefined;
  if (root && isModel(root)) {
    for (const m of [root, ...composedFor(root)].flatMap((r) => r.members)) {
      if (isPayloadDecl(m) && m.name === name) return m;
    }
  }
  return undefined;
}

export function findFunctionInEnv(env: Env, name: string): FunctionDecl | undefined {
  // `env.workflow` carries the aggregate-parity `function` members too, so a
  // workflow-fn call's result type resolves the same way (workflow-and-applier.md).
  const owners: Array<Aggregate | EntityPart | ValueObject | Workflow | undefined> = [
    env.part,
    env.aggregate,
    env.valueObject,
    env.workflow,
  ];
  for (const o of owners) {
    if (!o) continue;
    for (const m of o.members) {
      if (isFunctionDecl(m) && m.name === name) return m;
    }
  }
  return inheritedFunction(env.aggregate, name);
}

/** The `function` called `name` that `agg` inherits, nearest ancestor first.
 *  Enrichment brings every base function down to the concrete. */
export function inheritedFunction(
  agg: Aggregate | undefined,
  name: string,
): FunctionDecl | undefined {
  const seen = new Set<Aggregate>();
  for (let cur = agg?.superType?.ref; cur && !seen.has(cur); cur = cur.superType?.ref) {
    seen.add(cur);
    const fn = cur.members.find((m): m is FunctionDecl => isFunctionDecl(m) && m.name === name);
    if (fn) return fn;
  }
  return undefined;
}

export function findOperationInEnv(env: Env, name: string): AnyOperation | undefined {
  const own = partOperation(env.part, name);
  if (own) return own;
  if (!env.aggregate) return undefined;
  for (const m of env.aggregate.members) {
    if (isOperation(m) && m.name === name) return m;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Misc AST helpers
// ---------------------------------------------------------------------------

/** The `.ddd` source text behind an AST node — the human-readable label a
 *  `requires` failure carries into the server's `forbidden` log line
 *  (`Forbidden: <source>`); the response never carries it.
 *
 *  A MACRO-emitted node has no `$cstNode` (it was never parsed), so the raw
 *  CST lookup falls through to the useless placeholder `<expr>`.  That is
 *  exactly the case `crud(requires: <Policy>)` produces — every gate on a
 *  macro-emitted create / update / destroy — so re-print the node from the
 *  AST instead: the same printer the LSP "unfold macro" action uses, which
 *  renders the synthesised `requires Manager()` back to `Manager()`.  The
 *  printer throws on a node type it has no arm for; a label is never worth
 *  failing a build over, so an unprintable node keeps the placeholder. */
export function cstText(node: AstNode | undefined): string {
  if (!node) return "";
  const cst = (node as { $cstNode?: { text?: string; offset?: number } }).$cstNode;
  if (cst?.text != null) return withCatalogueStrings(node, cst.text, cst.offset ?? 0);
  try {
    return printExpr(node as Expression);
  } catch {
    return "<expr>";
  }
}

/** `text` (the source of `node`, starting at `offset`) with each bare role /
 *  permission name written as the wire string it stands for, so a gate's label
 *  reads as the comparison the server runs (`currentUser.role == clerk`). */
function withCatalogueStrings(node: AstNode, text: string, offset: number): string {
  const edits: { at: number; len: number; to: string }[] = [];
  const visit = (n: AstNode): void => {
    if (!isNameRef(n)) return;
    const entry = catalogueEntry(n.name, n);
    const cst = (n as { $cstNode?: { offset: number; length: number } }).$cstNode;
    if (!entry || !cst) return;
    const wire =
      entry.kind === "role" ? entry.decl.name : permissionRuntimeString(entry.sub, entry.decl.name);
    edits.push({ at: cst.offset - offset, len: cst.length, to: JSON.stringify(wire) });
  };
  visit(node);
  for (const d of AstUtils.streamAllContents(node)) visit(d);
  let out = text;
  for (const e of edits.sort((a, b) => b.at - a.at)) {
    if (e.at < 0 || e.at + e.len > out.length) continue;
    out = out.slice(0, e.at) + e.to + out.slice(e.at + e.len);
  }
  return out;
}

/** The reference inside `t` (through `?` and `[]`) marked `unchecked`. */
export function markUnchecked(t: TypeIR): TypeIR {
  switch (t.kind) {
    case "id":
      return { ...t, unchecked: true };
    case "optional":
      return { ...t, inner: markUnchecked(t.inner) };
    case "array":
      return { ...t, element: markUnchecked(t.element) };
    default:
      return t;
  }
}

/** The variant type a match arm names.  An arm that names an enum value or
 *  `null` over a subject that is no enum has none, and phase ④ refuses it. */
export function lowerArmType(t: TypeAtom | undefined, env: Env): TypeIR {
  return t ? lowerAtom(t, env) : { kind: "none" };
}

/** `Ok` written as a match arm's variant, with no declared type of that name:
 *  the success arm of an operation that answers nothing. */
export function isOkArm(t: TypeAtom | undefined): boolean {
  if (!t) return false;
  const base = t.base;
  return (
    !t.array &&
    !t.optional &&
    !t.ctors?.length &&
    isNamedType(base) &&
    base.target?.$refText === "Ok" &&
    !base.target.ref
  );
}
