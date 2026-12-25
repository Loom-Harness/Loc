import { resolveErrorStatus } from "../../util/error-defaults.js";
import { snake } from "../../util/naming.js";
import {
  destroyVersionCheck,
  operationVersionCheck,
  readsIfMatch,
} from "../enrich/version-check.js";
import { emitsRestDestroy } from "../enrich/wire-projection.js";
import { RATE_LIMITED_STATUS } from "../plan/rate-limit.js";
import { savePreconditionsOf } from "../plan/save-preconditions.js";
import {
  createCanRepeatKey,
  operationCanRepeatKey,
  uniqueConflictStatus,
} from "../plan/unique-conflict.js";
import {
  type AggregateIR,
  type FindIR,
  type OperationIR,
  operationIsGuarded,
  PLAIN_FIND_FLAGS,
  type RepositoryIR,
  type TypeIR,
} from "../types/loom-ir.js";
import { loweredFind } from "../types/lowered.js";
import {
  type ApiMethod,
  type ApiOperationIR,
  type ApiOperationParamIR,
  type ApiStatusContext,
  absenceUnionAbsent,
  aggregateBase,
  collectionSuccess,
  denialOverridesFor,
  findValidatesRequest,
  routeSlot,
} from "./api-surface.js";
import {
  canonicalCreate,
  canonicalDestroy,
  emitsRestCreate,
  restCreateName,
} from "./canonical-lifecycle.js";
import { isPermissionQueryOp, lifecycleGates } from "./op-gates.js";
import { errorStatuses, UNPROCESSABLE_ENTITY } from "./openapi-errors.js";
import {
  camelId,
  listCallName,
  type OpIdTokens,
  opCan,
  opCreate,
  opDestroy,
  opFind,
  opGetById,
  opOperation,
} from "./openapi-ids.js";
import { byIdRouteFind } from "./read-gates.js";

/** Assemble one operation of `agg`. */
function shape(
  agg: AggregateIR,
  statuses: ApiStatusContext | undefined,
  kind: ApiOperationIR["kind"],
  idTokens: OpIdTokens,
  method: ApiMethod,
  path: string,
  params: readonly ApiOperationParamIR[],
  responseType: TypeIR | undefined,
  errorStatuses: readonly number[],
  source?: { readonly find?: FindIR; readonly operation?: OperationIR },
): ApiOperationIR {
  return {
    idTokens,
    id: camelId(idTokens),
    ...(source?.find?.name === "all" ? { callName: listCallName(agg.name) } : {}),
    method,
    path,
    aggregate: agg.name,
    kind,
    params,
    ...(responseType ? { responseType } : {}),
    errorStatuses,
    ...(source?.find ? { find: source.find } : {}),
    ...(source?.operation ? { operation: source.operation } : {}),
    ...(agg.derivedSurface === "unmounted" ||
    statuses?.explicitRouteSlots?.has(routeSlot(method, path))
      ? { claimedByExplicitRoute: true as const }
      : {}),
  };
}

function statusResolver(statuses: ApiStatusContext | undefined): (name: string) => number {
  return (name) => resolveErrorStatus(name, denialOverridesFor(statuses));
}

// POST /api/<aggs>/ — create.  Gated exactly as the route emitters gate it:
// a non-constructible aggregate (no create, or create-by-parent only) has
// no REST create route.
export function createOperation(
  agg: AggregateIR,
  statuses: ApiStatusContext | undefined,
): ApiOperationIR | undefined {
  if (!emitsRestCreate(agg)) return undefined;
  const base = aggregateBase(agg.name);
  const resolveStatus = statusResolver(statuses);

  return shape(
    agg,
    statuses,
    "create",
    opCreate(agg.name, restCreateName(agg)),
    "post",
    // NO trailing slash.  The callee mounts its sub-router at `/api/<aggs>`
    // with a `"/"` route inside, which Hono composes to `/api/<aggs>` — and
    // `/api/<aggs>/` 404s against it.  A client asking for the slashed form
    // fails at RUNTIME while compiling perfectly, which is exactly the defect
    // this derivation exists to prevent.  Verified by booting both services:
    // `POST /api/orders/` answered 404, `POST /api/orders` answered 201.
    base,
    createBodyParams(agg),
    // NOTE — the declared type is the aggregate, but the SHIPPED Hono create
    // route answers `201 { id }` only (`CreateOrderResponse`), not the whole
    // entity.  Consumers that PARSE the body must use the id envelope, which
    // is why every client emitter special-cases `kind === "create"`.  The
    // declared type is left as the entity because the caller's binding is
    // typed from it and narrowing it to an id is a wire-visible retype of
    // every existing call site — a separate, deliberate change.
    entityType(agg.name),
    // A `requires` in the canonical `create` declares 403 — the gate is
    // rendered by every backend (route / command handler / service /
    // context), so the derivation must publish what they answer.
    [
      ...new Set([
        ...errorStatuses("create", lifecycleGates(canonicalCreate(agg)).length > 0, resolveStatus),
        ...(createCanRepeatKey(agg)
          ? [uniqueConflictStatus(statuses?.structuralErrorStatuses)]
          : []),
      ]),
    ].sort((a, b) => a - b),
  );
}

// GET /api/<aggs>/{id} — gated by the author's `find byId(id: T id): T?
// requires …` when declared (M-T3.19); the entry carries that find so a
// route builder renders ITS gate rather than re-locating it.  Under
// denyByDefault an undeclared one carries the synthesised DENY gate instead
// (`byIdRouteFind`), so the route fails closed with 403.
export function getByIdOperation(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  statuses: ApiStatusContext | undefined,
): ApiOperationIR {
  const base = aggregateBase(agg.name);
  const resolveStatus = statusResolver(statuses);
  const byId = byIdRouteFind(repo);
  // A write that addresses a row passes the by-id read's gate first, on a
  // backend that orders reads before writes.
  const _writesReadGated =
    statuses?.readsBeforeWrites === true && (byId && loweredFind(byId).requires) !== undefined;
  return shape(
    agg,
    statuses,
    "getById",
    opGetById(agg.name),
    "get",
    `${base}/{id}`,
    [idParam()],
    entityType(agg.name),
    errorStatuses("getById", (byId && loweredFind(byId).requires) !== undefined, resolveStatus),
    byId ? { find: byId } : undefined,
  );
}

// DELETE /api/<aggs>/{id} — only when the aggregate exposes a REST destroy
// (the shared predicate next to `emitsRestCreate`).  `ReferencedInUse`
// resolves through the context's `httpStatus` map, matching the emitters'
// `resolveErrorStatus("ReferencedInUse", ctx.structuralErrorStatuses)`.
export function destroyOperation(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  statuses: ApiStatusContext | undefined,
): ApiOperationIR | undefined {
  if (!emitsRestDestroy(agg)) return undefined;
  const base = aggregateBase(agg.name);
  const resolveStatus = statusResolver(statuses);
  const byId = byIdRouteFind(repo);
  // A write that addresses a row passes the by-id read's gate first, on a
  // backend that orders reads before writes.
  const writesReadGated =
    statuses?.readsBeforeWrites === true && (byId && loweredFind(byId).requires) !== undefined;

  return shape(
    agg,
    statuses,
    "destroy",
    opDestroy(agg.name),
    "delete",
    `${base}/{id}`,
    [idParam()],
    undefined,
    // Same for the canonical `destroy` — its gate runs after the load, so the
    // declared set is 403 + 404 + the FK-restrict conflict.  The resolver
    // widens from `structuralErrorStatuses` to the denial merge so the new
    // `Forbidden` rung honours a `httpStatus Forbidden -> <code>` override
    // exactly as the `operation` kind does; `ReferencedInUse` is unaffected —
    // the structural fold enumerates all four structural names by
    // construction and is spread last, so it still wins.
    [
      ...new Set([
        ...errorStatuses(
          "destroy",
          lifecycleGates(canonicalDestroy(agg)).length > 0 || writesReadGated,
          resolveStatus,
        ),
        // A `versioned` row's DELETE reads `If-Match` like a named operation, so
        // a stale tag answers `ConcurrencyConflict`.
        ...(readsIfMatch(destroyVersionCheck(agg))
          ? [resolveErrorStatus("ConcurrencyConflict", statuses?.structuralErrorStatuses)]
          : []),
        // The guarded DELETE answers each save-time precondition's error.
        ...savePreconditionsOf(agg, "delete").map((p) =>
          resolveErrorStatus(p.error, statuses?.errorStatusOverrides),
        ),
      ]),
    ].sort((a, b) => a - b),
  );
}

// POST /api/<aggs>/{id}/<op> — a public, non-canonical operation.
export function commandOperation(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  op: OperationIR,
  statuses: ApiStatusContext | undefined,
): ApiOperationIR | undefined {
  if (isCanonical(op)) return undefined; // create/destroy have their own shapes
  // A `private` operation has no HTTP surface — every backend's route
  // emitter filters on `visibility === "public"`, so lifting a private op
  // here would type a call to a route that does not exist.
  if (op.visibility !== "public") return undefined;
  const base = aggregateBase(agg.name);
  const byId = byIdRouteFind(repo);
  // A write that addresses a row passes the by-id read's gate first, on a
  // backend that orders reads before writes.
  const writesReadGated =
    statuses?.readsBeforeWrites === true && (byId && loweredFind(byId).requires) !== undefined;
  const slug = snake(op.routeSlug ?? op.name);

  return shape(
    agg,
    statuses,
    "operation",
    opOperation(agg.name, op.name),
    "post",
    `${base}/{id}/${slug}`,
    [idParam(), ...operationBodyParams(op)],
    // NO entity fallback.  A domain operation that declares no `: T` answers
    // `204` with NO BODY — that is what the Hono route emits, and what every
    // other backend mirrors.  Typing it as the aggregate made each client
    // declare `Promise<Order>` and run `OrderResponse.parse(await res.json())`
    // against an empty body: a RUNTIME throw on all five backends, from code
    // that compiles perfectly on both sides.  Caught by the success-body-shape
    // gate in `api-surface.test.ts`; `updateOrder` was live when it landed.
    op.returnType,
    operationErrorStatuses(agg, op, statuses, writesReadGated),
    { operation: op },
  );
}

// The `GET /{id}/can_<op>` companion exists exactly for an operation with
// a permission query (`isPermissionQueryOp`): a `when`-gated operation
// none of whose `requires` gates reads a parameter.  Every backend's probe
// and every frontend's gate hook follow these entries.
//
// `responseType` is the value the caller cares about; the wire body is the
// fixed `{ allowed: <bool> }` envelope, which a client emitter unwraps the
// same way it unwraps ProblemDetails on the error side.
export function gateProbeOperation(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  op: OperationIR,
  statuses: ApiStatusContext | undefined,
): ApiOperationIR | undefined {
  if (isCanonical(op) || op.visibility !== "public" || !isPermissionQueryOp(op)) return undefined;
  const base = aggregateBase(agg.name);
  const resolveStatus = statusResolver(statuses);
  const byId = byIdRouteFind(repo);
  const slug = snake(op.routeSlug ?? op.name);

  return shape(
    agg,
    statuses,
    "gateProbe",
    opCan(agg.name, op.name),
    "get",
    `${base}/{id}/can_${slug}`,
    [idParam()],
    { kind: "primitive", name: "bool" },
    // The probe reads the row exactly as `GET /{id}` does, so it refuses
    // exactly as that read does (the gate ladder, docs/auth.md): the read
    // gate's 403, the read scope's 404.  The operation's own `requires`
    // and `when` answer `{ allowed: false }`.
    errorStatuses("getById", (byId && loweredFind(byId).requires) !== undefined, resolveStatus),
    { operation: op },
  );
}

// GET /api/<aggs> — the auto `all` find, registered last (root path, so it
// cannot be shadowed by `/{id}`).
export function listOperation(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  statuses: ApiStatusContext | undefined,
): ApiOperationIR | undefined {
  const all = repo?.finds.find((f) => f.name === "all");
  if (!all) return undefined;
  const base = aggregateBase(agg.name);

  return shape(
    agg,
    statuses,
    "find",
    opFind(agg.name, "all"),
    "get",
    // NO trailing slash — see the create arm above.  `GET /api/orders/` 404s.
    base,
    findParams(all),
    all.returnType,
    findErrorStatuses(all, loweredFind(all).requires !== undefined, agg.name, statuses),
    { find: all },
  );
}

/** The read operations a ROUTED polymorphic base serves — `GET /api/<bases>`
 *  (the paged envelope, each item tagged with its concrete's `type`) and,
 *  under TPH only, `GET /api/<bases>/{id}`.  A TPC hierarchy has no shared id
 *  space, so it has no by-id route.  Whether the base is routed at all is the
 *  caller's question (`routedPolymorphicRead` in `ir/plan/`); this only shapes
 *  the operations for a base that is.  The base-reader builders render these
 *  routes, so the per-aggregate route builders never see them. */
export function derivePolymorphicReadOperations(
  base: AggregateIR,
  layout: "sharedTable" | "ownTable",
  statuses: ApiStatusContext,
  /** True when a concrete's list-read gate rides the base read — both reads
   *  then answer its 403 (`polymorphicReadGates`, `ir/plan/`). */
  guarded: boolean,
): ApiOperationIR[] {
  const path = aggregateBase(base.name);
  const resolve = (name: string): number => resolveErrorStatus(name, denialOverridesFor(statuses));
  const all: FindIR = {
    ...PLAIN_FIND_FLAGS,
    name: "all",
    params: [],
    returnType: { kind: "genericInstance", ctor: "paged", arg: entityType(base.name) },
  };
  const op = (
    kind: "getById" | "find",
    idTokens: OpIdTokens,
    opPath: string,
    params: readonly ApiOperationParamIR[],
    responseType: TypeIR,
    errorStatusesOut: readonly number[],
    find?: FindIR,
  ): ApiOperationIR => ({
    idTokens,
    id: camelId(idTokens),
    ...(find?.name === "all" ? { callName: listCallName(base.name) } : {}),
    method: "get",
    path: opPath,
    aggregate: base.name,
    kind,
    params,
    responseType,
    errorStatuses: errorStatusesOut,
    ...(find ? { find } : {}),
    polymorphicBase: true,
  });
  return [
    ...(layout === "sharedTable"
      ? [
          op(
            "getById",
            opGetById(base.name),
            `${path}/{id}`,
            [idParam()],
            entityType(base.name),
            errorStatuses("getById", guarded, resolve),
          ),
        ]
      : []),
    op(
      "find",
      opFind(base.name, "all"),
      path,
      [],
      all.returnType as TypeIR,
      findErrorStatuses(all, guarded, base.name, statuses),
      all,
    ),
  ];
}

function createBodyParams(agg: AggregateIR): ApiOperationParamIR[] {
  // The create body is the aggregate's createInput projection; the caller
  // sends it as one JSON object, so it is a single body param carrying the
  // entity's create shape rather than one param per field.
  return [{ name: "body", type: entityType(agg.name), location: "body" }];
}

/** True when the operation is the unnamed canonical `create`/`destroy` — those
 *  are emitted by their own route arms above, never as `POST /{id}/<op>`. */
function isCanonical(op: OperationIR): boolean {
  return op.canonical === true;
}

function operationBodyParams(op: OperationIR): ApiOperationParamIR[] {
  return op.params.map((p) => ({ name: p.name, type: p.type, location: "body" as const }));
}

function findParams(find: FindIR): ApiOperationParamIR[] {
  return find.params.map((p) => ({ name: p.name, type: p.type, location: "query" as const }));
}

function idParam(): ApiOperationParamIR {
  return { name: "id", type: { kind: "primitive", name: "guid" }, location: "path" };
}

/**
 * The error statuses a find declares, keyed the same way every backend keys
 * them: an ABSENCE-returning find (`T?` / `T or NotFound`) can 404 — or
 * the absent payload's `httpStatus`-resolved status when the union rides an
 * error payload — while a collection or single-valued find declares nothing.
 *
 * `guarded` is passed through but is INERT TODAY: `errorStatuses` branches on
 * it only for `operation`/`workflow`, so every find declares the same set gated
 * or not.  That is a real gap — a `requires`-gated read DOES answer 403 at
 * runtime, and the negative-authz half of M-T3.13 asserts exactly that against
 * a booted backend — but it is a gap in all five backends equally, not in this
 * derivation.  Threading the flag here rather than hardcoding `false` is the
 * point of having one table: when the shared arm learns about guarded finds,
 * every backend AND this derivation gain the 403 together, instead of this
 * module declaring a status no backend publishes and recreating the two-truths
 * problem it exists to remove.
 */
function findErrorStatuses(
  find: FindIR,
  guarded: boolean,
  aggName: string,
  statuses: ApiStatusContext | undefined,
): number[] {
  // The SAME resolver `operationErrorStatuses` below already threads.  It was
  // missing from all three find arms (M-T9.25 round 2, probe 1): `errorStatuses`
  // takes `resolve` as an OPTIONAL parameter, so omitting it reads exactly like
  // "nothing declared" — no type error, and with no override the resolved value
  // IS the literal, so default emission cannot tell the two apart.  Result:
  // `httpStatus Forbidden -> 451` moved a gated OPERATION's declared response
  // set on all five backends and silently not a gated FIND's.  Same shape as the
  // `mergeContexts` bug that opened this mission — an optional field whose
  // absence is indistinguishable from its default.
  const resolve = (name: string): number => resolveErrorStatus(name, denialOverridesFor(statuses));
  // The wire-validation tier, when this find's route parses anything (see
  // `findValidatesRequest`).  Added HERE rather than in the shared table for
  // the same reason the absent-union status below is: it is a fact about this
  // find's ROUTE SHAPE, which `OpErrorKind` alone cannot express — the three
  // find kinds cover both a param-less `find recent(): Product[]` (validates
  // nothing, declares nothing) and a paged `find all` (always parses `?page=`).
  const validation = findValidatesRequest(find) ? [UNPROCESSABLE_ENTITY] : [];
  const withValidation = (statusesOut: readonly number[]): number[] =>
    [...new Set([...statusesOut, ...validation])].sort((a, b) => a - b);
  const absent = absenceUnionAbsent(find.returnType, aggName);
  if (absent) {
    // The `none` unit is the stdlib 404; an error payload answers its
    // `httpStatus`-resolved status — the same
    // `errorStatusOverrides?.[tag] ?? defaultErrorStatus(tag)` read every
    // backend's union-find arm performs at its own emit site today.  A
    // `requires` gate keeps its 403 on BOTH absence shapes (#2363's rung —
    // python's union arm declares it by hand; dropping it here would re-open
    // the exact "patched one arm, not the other" split that PR fixed).
    if (absent.kind === "none")
      return withValidation(errorStatuses("findOptional", guarded, resolve));
    const set = new Set(guarded ? [resolve("Forbidden")] : []);
    set.add(resolveErrorStatus(absent.tag, statuses?.errorStatusOverrides));
    return withValidation([...set]);
  }
  if (find.returnType?.kind === "optional") {
    return withValidation(errorStatuses("findOptional", guarded, resolve));
  }
  return withValidation(
    errorStatuses(collectionSuccess(find.returnType) ? "findList" : "findSingle", guarded, resolve),
  );
}

/**
 * The error statuses a domain operation declares.
 *
 * The base set comes from the shared table; the two CONFLICT statuses are
 * per-operation facts the table cannot know, and each backend adds them at its
 * own call site: a `when` state gate can answer `Disallowed` (409), and a
 * versioned aggregate's `update` can answer `ConcurrencyConflict` (409) on a
 * stale `If-Match`.  Both resolve through the context's `httpStatus` map
 * (`structuralErrorStatuses`) exactly as the emitters resolve them, so a
 * remapped conflict reaches this derivation too; with no override both
 * collapse to one 409.
 */
function operationErrorStatuses(
  agg: AggregateIR,
  op: OperationIR,
  statuses: ApiStatusContext | undefined,
  readGated: boolean,
): number[] {
  const out = new Set(
    errorStatuses(
      "operation",
      operationIsGuarded(op) || readGated,
      (name) => resolveErrorStatus(name, denialOverridesFor(statuses)),
      { readsBody: op.params.length > 0 },
    ),
  );
  if (op.rateLimit) out.add(RATE_LIMITED_STATUS);
  if (op.when) out.add(resolveErrorStatus("Disallowed", statuses?.structuralErrorStatuses));
  // A route that reads `If-Match` answers a stale tag with the conflict.
  if (readsIfMatch(operationVersionCheck(agg, op))) {
    out.add(resolveErrorStatus("ConcurrencyConflict", statuses?.structuralErrorStatuses));
  }
  if (operationCanRepeatKey(agg, op.name)) {
    out.add(uniqueConflictStatus(statuses?.structuralErrorStatuses));
  }
  // A save-time precondition's `else` error: the guarded UPDATE that matched
  // no row answers it with the status the context resolves for that name.
  for (const p of savePreconditionsOf(agg, "update")) {
    out.add(resolveErrorStatus(p.error, statuses?.errorStatusOverrides));
  }
  // A union RETURN's error arms (`operation reserve(): Order or OutOfStock`)
  // each declare their resolved status — every backend's returning-operation
  // emitter derives exactly this set from the variants whose name is an
  // `error`-kind payload.
  if (op.returnType?.kind === "union") {
    for (const v of op.returnType.variants) {
      if (v.kind === "entity" && v.declKind === "error") {
        out.add(resolveErrorStatus(v.name, statuses?.errorStatusOverrides));
      }
    }
  }
  return [...out].sort((a, b) => a - b);
}

function entityType(aggName: string): TypeIR {
  return { kind: "entity", name: aggName, declKind: "aggregate" };
}
