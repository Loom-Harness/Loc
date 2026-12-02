// Shared selection + naming logic for the explicit application/transport
// scaffold macros (unfoldable-api-derivation.md, A3).  `scaffoldHandlers`
// (context-targeted) emits a `commandHandler` / `queryHandler` per eligible
// source (aggregate operation / create / repository find / get-by-id) and
// `scaffoldApi` (api-targeted) emits the `route` that binds to it — so the two
// MUST agree on (a) which sources are eligible and (b) the derived handler name
// / HTTP method / route path.  Both derive everything here, so a route can
// never target a handler the other macro didn't emit.
//
// A3.2 generalises the original A3 (operations only) to a DISCRIMINATED target
// set spanning three more source kinds:
//   - `create`  → commandHandler constructing the aggregate     → POST /<coll>
//   - `find`    → queryHandler running the repository find       → GET  /<coll>/<find>
//   - `getById` → queryHandler loading one aggregate by id       → GET  /<coll>/{id}
// plus the original `operation` (unchanged: POST /<coll>/{id}/<op>).
//
// `destroy` is deliberately NOT emitted here — see the note on `handlerTargets`.

import { AstUtils } from "langium";
import { diagMessage } from "../../../diagnostics/messages.js";
import type {
  Aggregate,
  BoundedContext,
  Create,
  Destroy,
  HttpMethod,
  Operation,
  Parameter,
  Property,
  Repository,
  TypeAtom,
  TypeRef,
} from "../../../language/generated/ast.js";
import {
  isAggregate,
  isCommandHandler,
  isCreate,
  isDestroy,
  isOperation,
  isPayloadDecl,
  isQueryHandler,
  isRepository,
} from "../../../language/generated/ast.js";
import { gatesReadRepository, hasPermissionQuery } from "../../../language/op-gate-params.js";
import { plural, snake, upperFirst } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { createInputProperties } from "../../api/index.js";
/** The id parameter name a generated handler takes, and the path parameter
 * its route binds: `id`, the spelling the derived surface serves, so a
 * scaffolded route and `api X from S` declare the same contract.  Inside the
 * handler the declared `id` shadows the implicit entity id. */
export const ID_PARAM = "id";

/** The plural-snake collection path segment for an aggregate: `Order` →
 * `/orders`.  The base of every create / find / get-by-id route. */
export function collectionPath(aggName: string): string {
  return `/${routeSegmentFor(aggName)}`;
}

/** Handler name for an operation on an aggregate: `<Op><Agg>` (`cancel` on
 * `Order` → `CancelOrder`).  Unchanged from A3. */
export function handlerName(opName: string, aggName: string): string {
  return `${upperFirst(opName)}${upperFirst(aggName)}`;
}

/** The route path for an operation on an aggregate:
 * `/<plural-snake-agg>/{id}/<snake-op>` (`cancel` on `Order` →
 * `/orders/{id}/cancel`). */
export function routePath(aggName: string, opName: string): string {
  return `${collectionPath(aggName)}/{${ID_PARAM}}/${snake(opName)}`;
}

/** One eligible source in a context, carrying the aggregate + the repository
 * that loads it by id.  Discriminated on `kind`: the kind-specific declaration
 * (`op` / `create` / `find`) rides alongside; `getById` is a synthetic per-
 * aggregate read with no source declaration. */
export type HandlerTarget =
  | {
      readonly kind: "operation";
      readonly agg: Aggregate;
      readonly repo: Repository;
      readonly op: Operation;
    }
  | {
      readonly kind: "create";
      readonly agg: Aggregate;
      readonly repo: Repository;
      readonly create: Create;
    }
  | { readonly kind: "getById"; readonly agg: Aggregate; readonly repo: Repository }
  | {
      readonly kind: "destroy";
      readonly agg: Aggregate;
      readonly repo: Repository;
      readonly destroy: Destroy;
    };

/** The aggregate's CANONICAL destroy — the unnamed `destroy { }` terminator
 * (`d.name == null`, matching `lowerDestroy`'s `canonical` rule).  This is the
 * exact source the repository's delete verb is gated on (`agg.canonicalDestroy`
 * → `delete`/`DeleteAsync`/… emission), so scaffolding a destroy handler only
 * when one is present keeps the handler body's `<Repo>.remove(o)` call bound to
 * a delete verb the repo actually emits.  `with crudish` supplies one; an
 * explicit unnamed `destroy { }` does too. */
function canonicalDestroyOf(agg: Aggregate): Destroy | undefined {
  return (agg.members ?? []).filter(isDestroy).find((d) => d.name == null);
}

/** Aggregates of `ctx` split by whether `scaffoldHandlers` / `scaffoldApi` can
 * serve them: `served` pairs each aggregate with the repository that loads it by
 * id; `unserved` are repository-less aggregates that DO declare a write surface
 * (a public operation, a `create`, a canonical `destroy` — incl. those
 * `with crudish` supplies), i.e. the ones an author would expect handlers for.
 * A repository-less aggregate has nothing to `getById` through, so neither macro
 * emits for it — and a repository-less aggregate is legitimate (a tenant
 * registry the API never exposes), so this is reported, not refused.
 *
 * The ONE eligibility predicate both macros (and the contract records) route
 * through, so they can never disagree. */
function partitionAggregates(ctx: BoundedContext): {
  readonly served: readonly { readonly agg: Aggregate; readonly repo: Repository }[];
  readonly unserved: readonly Aggregate[];
} {
  const members = ctx.members ?? [];
  const repos = members.filter(isRepository);
  const served: { agg: Aggregate; repo: Repository }[] = [];
  const unserved: Aggregate[] = [];
  for (const agg of members.filter(isAggregate)) {
    const repo = repos.find((r) => r.aggregate?.$refText === agg.name);
    if (repo) {
      served.push({ agg, repo });
      continue;
    }
    const hasWriteSurface =
      (agg.members ?? []).some((m) => isCreate(m) || (isOperation(m) && !m.private)) ||
      canonicalDestroyOf(agg) != null;
    if (hasWriteSurface) unserved.push(agg);
  }
  return { served, unserved };
}

/** The repository-less aggregates with a write surface that `scaffoldHandlers`
 * reports as skipped (see `partitionAggregates`), each with the message naming
 * it and the `repository` declaration that would make it served. */
export function unservedAggregateMessages(ctx: BoundedContext): string[] {
  return partitionAggregates(ctx).unserved.map((agg) =>
    diagMessage("loom.scaffold-aggregate-unserved", {
      agg: agg.name,
      context: ctx.name,
      repo: plural(agg.name),
    }),
  );
}

/** Every eligible source in `ctx`, one per `served` entry of `partitionAggregates`.
 *
 * Emitted kinds: `getById` (one per aggregate), `create` (every `create`
 * factory action), `operation` (public operations), `find` (every declared
 * repository find), `destroy` (only when the aggregate has a CANONICAL destroy).
 *
 * `destroy` is emitted only for an aggregate carrying a canonical (unnamed)
 * `destroy { }` terminator — the exact source the repository's delete verb is
 * gated on.  The handler body loads the aggregate by id then calls
 * `<Repo>.remove(o)`, a first-class `repo-delete` handler statement (added in
 * the repo-delete slice) that every domain-logic backend renders to its own
 * repository delete verb.  An aggregate with no canonical destroy silently skips
 * the destroy target — mirroring how an aggregate with no repository is skipped
 * entirely — so a `route DELETE ...` is never emitted for a delete verb the
 * backend didn't generate. */
export function handlerTargets(ctx: BoundedContext): HandlerTarget[] {
  const errors = errorNames(ctx);
  const out: HandlerTarget[] = [];
  for (const { agg, repo } of partitionAggregates(ctx).served) {
    // An operation a handler cannot carry has no handler, and the derived
    // operation route keeps serving it: one answering a union a handler cannot
    // answer, and one whose gate reads a repository (only the operation's own
    // route evaluates that gate).
    out.push(
      ...targetsOf(agg, repo).filter(
        (t) =>
          !isOverridden(ctx, t) &&
          !(
            t.kind === "operation" &&
            (isUnservedUnion(t.op.returnType, errors) || gatesReadRepository(t.op))
          ),
      ),
    );
  }
  return out;
}

/** Whether the context already declares something of the target's handler
 *  name that is not the handler the scaffold would emit (a `command ShipOrder`
 *  record, a handler of another shape).  An authored declaration wins its name,
 *  so the scaffold handler is dropped and a route to it would send a record no
 *  handler takes; the derived surface keeps serving that slot. */
function isOverridden(ctx: BoundedContext, t: HandlerTarget): boolean {
  const taken = (ctx.members ?? []).find(
    (m) => (m as { name?: string }).name === targetHandlerName(t),
  );
  if (!taken) return false;
  if (!isCommandHandler(taken) && !isQueryHandler(taken)) return true;
  const only = taken.params.length === 1 ? taken.params[0]! : undefined;
  const base = only?.type?.base as { target?: { $refText?: string } } | undefined;
  return base?.target?.$refText !== targetRecordName(t);
}

/** The served aggregates whose every row a `List<Aggs>` query handler pages
 *  through (`let r = <Repo>.all()  return r`): the single-table relational
 *  ones, whose list read orders and slices in SQL.  An event-log, a
 *  non-relational saving shape, an inheritance member or an abstract base is
 *  left to the criterion and retrieval runs (`loom.paged-query-handler-shape`
 *  refuses the bare read there). */
export function listReadTargets(
  ctx: BoundedContext,
): readonly { readonly agg: Aggregate; readonly repo: Repository }[] {
  return partitionAggregates(ctx).served.filter(
    ({ agg }) =>
      agg.persistedAs !== "eventLog" &&
      (agg.shape ?? "relational") === "relational" &&
      !agg.superType &&
      !agg.isAbstract,
  );
}

/** The record every permission-query handler answers: `CanResult { allowed:
 *  bool }`, so the wire is `{allowed}` on every backend. */
export const CAN_RESULT = "CanResult";

/** One public operation whose permission query the scaffold serves: an op with
 *  a `when` guard whose gates read no parameter (`hasPermissionQuery`, the AST
 *  twin of the IR's `isPermissionQueryOp`).  An op whose gate reads a param has
 *  no answer before its arguments exist, so its button stays enabled and the
 *  submit answers 403/409. */
export function permissionQueryTargets(
  ctx: BoundedContext,
): readonly { readonly agg: Aggregate; readonly repo: Repository; readonly op: Operation }[] {
  return partitionAggregates(ctx).served.flatMap(({ agg, repo }) =>
    (agg.members ?? [])
      .filter(isOperation)
      .filter(hasPermissionQuery)
      .map((op) => ({ agg, repo, op })),
  );
}

/** `can<Op><Agg>` — a permission query's handler name (`ship` on `Order` →
 *  `canShipOrder`). */
export function canHandlerName(opName: string, aggName: string): string {
  return `can${upperFirst(opName)}${upperFirst(aggName)}`;
}

/** `Can<Op><Agg>Query` — the record a permission query takes (`ship` on
 *  `Order` → `CanShipOrderQuery`), carrying the aggregate's `id`. */
export function canRecordName(opName: string, aggName: string): string {
  return queryRecordName(canHandlerName(opName, aggName));
}

/** `<Handler>Query` — the record a scaffolded read handler takes
 *  (`ListOrderByInRegion` → `ListOrderByInRegionQuery`,
 *  `GetOrderByCode` → `GetOrderByCodeQuery`). */
export function queryRecordName(handlerName: string): string {
  return `${upperFirst(handlerName)}Query`;
}

/** The parameter a scaffolded read handler names its query record by. */
export const QUERY_PARAM = "query";

/** `/<coll>/{id}/can_<op>` — a permission query's route path. */
export function canRoutePath(aggName: string, opName: string): string {
  return `${collectionPath(aggName)}/{${ID_PARAM}}/can_${snake(opName)}`;
}

/** `List<Aggs>` — the list read's handler name (the record-name scheme: the
 *  verb, then the plural aggregate). */
export function listHandlerName(agg: Pick<Aggregate, "name">): string {
  return `List${plural(agg.name)}`;
}

/** A target as a request contract sees it: the same kinds, without the
 *  repository a handler body loads through. */
export type RequestTarget =
  | { readonly kind: "operation"; readonly agg: Aggregate; readonly op: Operation }
  | { readonly kind: "create"; readonly agg: Aggregate; readonly create: Create }
  | { readonly kind: "getById"; readonly agg: Aggregate }
  | { readonly kind: "destroy"; readonly agg: Aggregate; readonly destroy: Destroy };

/** Every request the context's deployable serves, one per target kind of
 *  each concrete aggregate — served or not.  An aggregate with no
 *  `repository` in source is still served: enrichment gives every concrete
 *  aggregate a repository, so its create / operation / destroy / get-by-id
 *  routes exist, and so must their request contracts.  An `abstract` base is
 *  never instantiated and serves nothing. */
export function requestTargets(ctx: BoundedContext): RequestTarget[] {
  const out: RequestTarget[] = [];
  for (const agg of (ctx.members ?? []).filter(isAggregate)) {
    if (agg.isAbstract) continue;
    out.push(...targetsOf(agg, undefined));
  }
  return out;
}

function targetsOf(agg: Aggregate, repo: Repository): HandlerTarget[];
function targetsOf(agg: Aggregate, repo: undefined): RequestTarget[];
function targetsOf(
  agg: Aggregate,
  repo: Repository | undefined,
): (HandlerTarget | RequestTarget)[] {
  const out: (HandlerTarget | RequestTarget)[] = [];
  // Read side first: get-by-id.
  out.push(repo ? { kind: "getById", agg, repo } : { kind: "getById", agg });
  // Write side: each `create` factory action.  Creates are never `private`.
  for (const create of (agg.members ?? []).filter(isCreate)) {
    out.push(repo ? { kind: "create", agg, repo, create } : { kind: "create", agg, create });
  }
  // Public operations only — `private operation`s are internal helpers.
  for (const op of (agg.members ?? []).filter(isOperation)) {
    if (op.private) continue;
    out.push(repo ? { kind: "operation", agg, repo, op } : { kind: "operation", agg, op });
  }
  // Destroy: only when a canonical `destroy { }` is present (so the repo emits
  // the delete verb the handler body calls).  DELETE /<coll>/{id}.
  const destroy = canonicalDestroyOf(agg);
  if (destroy)
    out.push(repo ? { kind: "destroy", agg, repo, destroy } : { kind: "destroy", agg, destroy });
  return out;
}

/** The members a create request carries, matching the IR input every
 *  backend's request DTO renders: an event-sourced aggregate's create takes its
 *  action's params (there is no field-derived factory), any other the
 *  create-input fields.  The command record lists the inherited fields too; the
 *  handler that reads it passes only the aggregate's own (`inherited: false`),
 *  because the AST factory-call check does not see inherited create inputs. */
export function createRequestMembers(
  agg: Aggregate,
  create: Create,
  opts: { inherited: boolean } = { inherited: true },
): readonly (Property | Parameter)[] {
  return agg.persistedAs === "eventLog" ? create.params : createInputProperties(agg, opts);
}

/** The derived handler name for a target — the single source of truth both
 * macros route through (the `commandHandler`/`queryHandler` name AND the
 * `route`'s handler segment), so a route always resolves to an emitted handler.
 *
 *   - operation → `<Op><Agg>`            (`cancel` on `Order` → `CancelOrder`)
 *   - create    → `Create<Agg>`, or `<Name><Agg>` for a named factory
 *                 (`create place(...)` → `PlaceOrder`)
 *   - getById   → `Get<Agg>ById`         (`Order` → `GetOrderById`, the
 *                 derived surface's `getOrderById` operationId)
 *   - destroy   → `Destroy<Agg>`         (`Order` → `DestroyOrder`)
 *
 * Every kind is aggregate-QUALIFIED (the aggregate name is the suffix), so two
 * aggregates in one context never mint the same handler name. */
export function targetHandlerName(t: HandlerTarget | RequestTarget): string {
  switch (t.kind) {
    case "operation":
      return handlerName(t.op.name, t.agg.name);
    case "create":
      return t.create.name
        ? `${upperFirst(t.create.name)}${upperFirst(t.agg.name)}`
        : `Create${upperFirst(t.agg.name)}`;
    case "getById":
      return `Get${upperFirst(t.agg.name)}ById`;
    case "destroy":
      return `Destroy${upperFirst(t.agg.name)}`;
  }
}

/** The request record a target's handler takes and its route sends — the
 * single source of truth for the record name, which `_contracts-shared`
 * declares, the handler's one parameter types, and `scaffoldApi` sends:
 * `<Handler>Command` for a write, `<Handler>Query` for the get-by-id read
 * (`CancelOrderCommand`, `GetOrderByIdQuery`). */
export function targetRecordName(t: HandlerTarget | RequestTarget): string {
  return `${targetHandlerName(t)}${t.kind === "getById" ? "Query" : "Command"}`;
}

/** Whether a target's record carries the aggregate's `id`: every kind that
 * addresses one existing aggregate (all but `create`).  The route's `{id}`
 * placeholder binds to it. */
export function targetCarriesId(t: HandlerTarget | RequestTarget): boolean {
  return t.kind !== "create";
}

/** The HTTP method a target binds to: POST for writes (create / operation),
 * GET for the get-by-id read, DELETE for `destroy`. */
export function targetMethod(t: HandlerTarget): HttpMethod {
  switch (t.kind) {
    case "create":
    case "operation":
      return "POST";
    case "getById":
      return "GET";
    case "destroy":
      return "DELETE";
  }
}

/** The route path for a target:
 *   - operation → `/<coll>/{id}/<op>`
 *   - create    → `/<coll>`
 *   - getById   → `/<coll>/{id}`
 *   - destroy   → `/<coll>/{id}` (same resource, DELETE method) */
export function targetPath(t: HandlerTarget): string {
  switch (t.kind) {
    case "operation":
      return routePath(t.agg.name, t.op.name);
    case "create":
      return collectionPath(t.agg.name);
    case "getById":
    case "destroy":
      return `${collectionPath(t.agg.name)}/{${ID_PARAM}}`;
  }
}

/** The names of the `error` records the model declares — the variants that
 * make an operation's union result an expected failure.  Read by name: a macro
 * expands before linking, so the result's references are still unresolved. */
export function errorNames(ctx: BoundedContext): Set<string> {
  const out = new Set<string>();
  for (const n of AstUtils.streamAllContents(AstUtils.findRootNode(ctx))) {
    if (isPayloadDecl(n) && n.kind === "error") out.add(n.name);
  }
  return out;
}

/** Whether a union result names an `error` variant. */
export function carriesError(result: TypeRef, errors: ReadonlySet<string>): boolean {
  if (result.alternatives.length === 0) return false;
  return [result, ...result.alternatives].some((v: TypeRef | TypeAtom) => {
    const b = v.base as { $type: string; target?: { $refText: string } };
    return b.$type === "NamedType" && !!b.target && errors.has(b.target.$refText);
  });
}

/** Whether a result is a union a handler cannot carry.  A handler's inline
 *  union result is one success variant plus its expected failures: with no
 *  `error` variant the union is not a failure, and with several success
 *  variants the Phoenix backend's `{:ok, value}` cannot tell them apart in the
 *  handler's `match`. */
function isUnservedUnion(result: TypeRef | undefined, errors: ReadonlySet<string>): boolean {
  if (result === undefined || result.alternatives.length === 0) return false;
  if (!carriesError(result, errors)) return true;
  const failures = [result, ...result.alternatives].filter((v: TypeRef | TypeAtom) => {
    const b = v.base as { $type: string; target?: { $refText: string } };
    return b.$type === "NamedType" && !!b.target && errors.has(b.target.$refText);
  });
  return result.alternatives.length + 1 - failures.length > 1;
}

/** The router slot a method + path occupies: every path parameter collapses to
 *  one placeholder, because every router matches `/orders/{orderId}` and
 *  `/orders/{id}` as the same route. */
export function routeSlotOf(method: string, path: string): string {
  return `${method.toLowerCase()} ${path.replace(/\{\w+\}/g, "{}")}`;
}
