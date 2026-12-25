// The api's operation set, as IR data — the single source of truth for what
// an `api` actually exposes over HTTP.
//
// WHY THIS EXISTS.  Until this module, the auto-CRUD route surface was not IR
// data: every backend re-derived it inside its own route builder (Hono's
// `routes-builder.ts` alone is ~2k lines, with independent .NET / Java /
// Python / Elixir siblings), and no contract artifact carried the routes.  Nothing in the pipeline could answer "what operations does
// `api SalesApi` expose, at which method and path, with which request and
// response types" — so nothing could type a CALL to it.
//
// The identity half was already centralized: `openapi-ids.ts` owns the
// canonical operationId token arrays every backend renders, and its doc
// comments already state each operation's canonical method + path
// (`POST /<aggs>`, `GET /<aggs>/{id}`, …).  This module promotes that
// documented shape into returned DATA and pairs it with the request/response
// `TypeIR`, so a consumer gets the whole operation rather than just its name.
//
// CONSUMERS.  The in-system typed service-to-service client (M-T4.8) was the
// first; since the route-builder unification, ALL FIVE backend route builders
// render from this derivation — route-set membership, paths, and declared
// error statuses come from here (Hono `routes-builder.ts`, .NET
// `cqrs/controller.ts`+`emit/api.ts`, python `routes-builder.ts`, java
// `emit/api.ts`+`emit/openapi-docs.ts`, elixir `vanilla/api-emit.ts`+
// `openapi-emit.ts`) — plus the five api-CLIENT emitters and the derived
// artifact bundle.
//
// FIDELITY.  The derivation was modelled on the SHIPPED Hono surface, and
// until the unification four independent re-derivations were held against it
// (`api-surface-parity.test.ts`, since retired).  Now that the builders
// render FROM it, fidelity means the RENDERING: `api-surface.test.ts` scrapes
// Hono's emitted bytes against this list, and each backend has a
// `test/generator/<backend>/api-surface-render.test.ts` sibling.
//
// SCOPE (honest partial).  Only the AGGREGATE surface is lifted: create,
// getById, destroy, domain operations + their gate probes, and repository
// finds.  Workflow, explicit-handler, projection, history and event-stream routes are NOT
// — see `apiSurfaceCoverage` below, which names them so a consumer
// can tell "no such operation" from "not yet derived" instead of silently
// treating the set as complete.

import { API_BASE_PATH } from "../../util/api-base.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { pagedReturn } from "../stdlib/generics.js";
import type { BoundedContextIR, FindIR, OperationIR, TypeIR } from "../types/loom-ir.js";
import { camelId, listCallName, type OpIdTokens, opList } from "./openapi-ids.js";
/** The name a `.ddd` caller writes for `op`. */
export function operationCallName(op: Pick<ApiOperationIR, "id" | "callName">): string {
  return op.callName ?? op.id;
}

/** The call name of the list read that emitted code names `id` (`allOrder` →
 *  `listOrders`), when `id` is one: a caller who writes it is told the name. */
export function listReadCallName(
  contexts: readonly Pick<BoundedContextIR, "aggregates">[],
  id: string,
): string | undefined {
  const agg = contexts.flatMap((c) => c.aggregates).find((a) => camelId(opList(a.name)) === id);
  return agg ? listCallName(agg.name) : undefined;
}

/** HTTP method, lowercase — the form every backend's route table uses. */
export type ApiMethod = "get" | "post" | "put" | "patch" | "delete";

/** What a caller sends in the request body / path / query. */
export interface ApiOperationParamIR {
  readonly name: string;
  readonly type: TypeIR;
  /** Where the value rides: a `{…}` path placeholder, a `?a=b` query
   *  parameter, or the JSON request body. */
  readonly location: "path" | "query" | "body";
}

/** One HTTP operation an `api` exposes.
 *
 *  `path` is ABSOLUTE and includes `API_BASE_PATH` plus the aggregate segment
 *  — i.e. exactly what a caller puts on the wire (`/api/orders/{id}`), not the
 *  router-relative fragment the backend emitters use (`/{id}`).  A client
 *  emitter must not have to know how the callee mounts its sub-routers. */
export interface ApiOperationIR {
  /** Canonical operationId tokens — rendered per backend idiom by
   *  `camelId` / `snakeId`.  The cross-backend identity of this operation. */
  readonly idTokens: OpIdTokens;
  /** `camelId(idTokens)` — the stable handle emitted code names the operation
   *  by. */
  readonly id: string;
  /** The name a `.ddd` caller writes, where it differs from `id`: the list
   *  read is called `listOrders` (`operationCallName`). */
  readonly callName?: string;
  readonly method: ApiMethod;
  readonly path: string;
  /** Aggregate this operation belongs to, for grouping + tags. */
  readonly aggregate: string;
  /** Which shipped route emitted it — lets a consumer reason about the
   *  operation class without re-parsing the path. */
  readonly kind: "create" | "getById" | "destroy" | "operation" | "gateProbe" | "find";
  readonly params: readonly ApiOperationParamIR[];
  /** Success (2xx) response type.  Absent for a 204 (destroy). */
  readonly responseType?: TypeIR;
  /** Non-2xx statuses this operation can answer with, so a client can type
   *  its failure union instead of collapsing every error into a throw.
   *  Resolved through the context's `httpStatus` maps when the derivation is
   *  given them (see `ApiStatusContext`) — i.e. these are the statuses the
   *  backend actually answers, not the unremapped defaults. */
  readonly errorStatuses: readonly number[];
  /** The `FindIR` a `kind: "find"` operation was derived from — so a route
   *  builder rendering this list can hand its existing find emitter the
   *  underlying IR node instead of re-locating it by name.  On a `getById`
   *  entry it is the synthesised by-id read (`byIdRouteFind`) — the carrier of
   *  that route's `requires` gate. */
  readonly find?: FindIR;
  /** The `OperationIR` behind a `kind: "operation"` or `"gateProbe"` entry —
   *  same purpose as `find`. */
  readonly operation?: OperationIR;
  /** Set when an explicit `route` claims this operation's slot
   *  (D-EXPLICIT-ROUTE-WINS), or when the deployable mounts no derived surface
   *  for the aggregate (`AggregateIR.derivedSurface`).  The operation stays
   *  in the list — a client keeps calling the slot — but a route or OpenAPI
   *  emitter renders `servedOperations(ops)` and skips it. */
  readonly claimedByExplicitRoute?: true;
  /** Set on the reads of an abstract base (`derivePolymorphicReadOperations`):
   *  the base-reader builders mount them, not the per-aggregate route
   *  builders. */
  readonly polymorphicBase?: true;
}

/** The per-context `httpStatus` override maps the derivation resolves error
 *  statuses through — the same two maps every backend's route emitter reads
 *  (`BoundedContextIR.errorStatusOverrides` for user `error` payloads,
 *  `.structuralErrorStatuses` for the structural-conflict built-ins).
 *  `deriveContextOperations` threads them automatically; passing nothing keeps
 *  the stdlib defaults, which is correct for single-context (no-api) lowering
 *  where the maps are undefined anyway. */
export interface ApiStatusContext {
  readonly errorStatusOverrides?: Readonly<Record<string, number>>;
  readonly structuralErrorStatuses?: Readonly<Record<string, number>>;
  /** `BoundedContextIR.explicitRouteSlots` — the slots the derived surface
   *  yields to an explicit route. */
  readonly explicitRouteSlots?: ReadonlySet<string>;
  /** `BoundedContextIR.readsBeforeWrites` — a write that addresses a row
   *  passes the row's read gate first, so it declares that gate's 403. */
  readonly readsBeforeWrites?: true;
}

/** The `httpStatus` map the DOMAIN FLOOR (`DomainError`) and `Forbidden` rungs
 *  resolve against (M-T5.20) — the same merge `denialOverrides` performs for
 *  the elixir backend: `errorStatusOverrides` (per-subdomain, carries every
 *  declared name) with `structuralErrorStatuses` (the app-wide fold) layered
 *  on top. Neither rung has a per-context tag of its own — both surface in
 *  app-global handlers — so this merge is what lets `httpStatus DomainError ->
 *  400` reach the declared response set here, matching the resolved status
 *  each backend's own runtime handler answers with. */
export function denialOverridesFor(statuses: ApiStatusContext | undefined): Record<string, number> {
  return { ...statuses?.errorStatusOverrides, ...statuses?.structuralErrorStatuses };
}

/** Route classes NOT yet lifted into `ApiOperationIR`.  Exported so a
 *  consumer can surface an honest "not derived yet" rather than treating the
 *  operation set as exhaustive. */
export const apiSurfaceCoverage = {
  lifted: ["create", "getById", "destroy", "operation", "gateProbe", "find"] as const,
  notLifted: [
    "workflow",
    "workflowInstances",
    "explicitHandler",
    "projectionQuery",
    // GET /<aggs>/{id}/history — the audit-history read.  Driven by the
    // SYNTHESIZED history find (`find.synthesized`, skipped below), so it was
    // never lifted; named here so the omission is a documented decision rather
    // than a hole discovered by diffing routers against this list.
    "history",
    // GET /<aggs>/{id}/events — an event-sourced aggregate's stream read.  The
    // scaffold macros print its `<Agg>Events` handler and route, so it is an
    // explicit-handler route on the wire; named here as the macros' own class.
    "eventStream",
  ] as const,
} as const;

/** The URL segment an aggregate's routes mount under — `Order` → `orders`.
 *  Every backend mounts under `routeSegmentFor` (src/util/storage-names.ts). */
export function aggregateSegment(aggName: string): string {
  return routeSegmentFor(aggName);
}

/** The router slot a method + ABSOLUTE path occupies: `"get /api/orders/{}"`.
 *  Every path parameter collapses to one placeholder, because every router
 *  matches `/orders/{orderId}` and `/orders/{id}` as the same slot; both the
 *  `{brace}` form the IR carries and Phoenix's `:colon` form are accepted. */
export function routeSlot(method: string, absolutePath: string): string {
  const normalized = absolutePath.replace(/\{\w+\}/g, "{}").replace(/:\w+/g, "{}");
  return `${method.toLowerCase()} ${normalized}`;
}

/** The slot an explicit `route` occupies — explicit routes mount under
 *  `API_BASE_PATH`, so its declared (base-relative) path is prefixed. */
export function explicitRouteSlot(route: { method: string; path: string }): string {
  return routeSlot(route.method, `${API_BASE_PATH}${route.path}`);
}

/** The OpenAPI tag of an aggregate's derived routes: the api whose surface they
 *  belong to, in a deployable's view of the aggregate; the collection segment
 *  where no api is known. */
export function derivedRouteTag(agg: {
  readonly name: string;
  readonly derivedSurface?: "unmounted" | { readonly api: string };
}): string {
  const surface = agg.derivedSurface;
  return typeof surface === "object" ? surface.api : routeSegmentFor(agg.name);
}

/** The derived operations a backend actually ROUTES (and declares in its
 *  OpenAPI document): everything but the slots an explicit route claims. */
export function servedOperations(ops: readonly ApiOperationIR[]): ApiOperationIR[] {
  return ops.filter((op) => !op.claimedByExplicitRoute);
}

/** Absolute mount prefix for an aggregate's routes (`/api/orders`). */
export function aggregateBase(aggName: string): string {
  return `${API_BASE_PATH}/${aggregateSegment(aggName)}`;
}

/** The success aggregate of an absence response (`Order?` / `Order or
 *  NotFound`), or undefined when the type is not one.
 *
 *  This is the one union shape a client has to treat specially, and the reason
 *  is on the wire, not in the type: a union find answers the success body
 *  DIRECTLY at 200 and rides the absent variant on its own status — there is no
 *  `type` discriminator (payloads.md §"Union finds — the untagged exception").
 *  So a client returns `T | null`, matching what a local union find binds and
 *  what a variant-`match` narrows against.
 *
 *  Shared rather than re-derived per backend: five client emitters need the
 *  same answer, and five copies of a rule is how this feature already shipped
 *  the same defect five times over. */
export function absenceUnionSuccess(t: TypeIR | undefined): string | undefined {
  // `Order?` (and `Order option`, which lowers to it) is the same wire.
  if (t?.kind === "optional") return t.inner.kind === "entity" ? t.inner.name : undefined;
  if (t?.kind !== "union" || t.variants.length !== 2) return undefined;
  const entity = t.variants.find((v) => v.kind === "entity");
  const absent = t.variants.find((v) => v.kind !== "entity");
  return entity?.kind === "entity" && absent ? entity.name : undefined;
}

/** The aggregate a COLLECTION-returning operation answers with, plus the
 *  carrier it rides in.
 *
 *  Two carriers reach the wire.  The auto-`findAll` returns `paged`, whose body
 *  is the envelope `{ items, page, pageSize, total, totalPages }`; a declared
 *  find returning `T[]` answers with a bare JSON array.  A client that ignores
 *  the distinction either loses the pagination fields or tries to read `.items`
 *  off an array.
 *
 *  Shared for the same reason as `absenceUnionSuccess` above: five emitters
 *  need one answer, and this feature has already shipped the same defect five
 *  times over from five copies of a rule. */
export function collectionSuccess(
  t: TypeIR | undefined,
): { readonly agg: string; readonly carrier: "paged" | "array" } | undefined {
  if (!t) return undefined;
  if (t.kind === "genericInstance" && t.ctor === "paged" && t.arg.kind === "entity") {
    return { agg: t.arg.name, carrier: "paged" };
  }
  if (t.kind === "array" && t.element.kind === "entity") {
    return { agg: t.element.name, carrier: "array" };
  }
  return undefined;
}

/** The ABSENT variant of an absence union returned by a find on `aggName`'s
 *  repository: the `none` unit, or the error payload it rides out on.
 *
 *  Distinct from `absenceUnionSuccess` because the two shapes are NOT the same
 *  in `TypeIR`: `Order or NotFound`'s absent arm is `kind: "none"`, but an
 *  error-payload union (`Order or OrderMissing`) carries the payload as a
 *  second `kind: "entity"` variant — only the aggregate name tells the success
 *  arm from the absent one, which is why this takes `aggName` (mirroring
 *  `findUnionSpec`'s discrimination in `generator/_payload/union-wire.ts`).
 *  `absenceUnionSuccess` misses that shape entirely (both variants are
 *  entities), which silently classified error-payload union finds as
 *  `findSingle` and declared NO error status while every backend declares the
 *  payload's resolved one. */
export function absenceUnionAbsent(
  t: TypeIR | undefined,
  aggName: string,
): { readonly kind: "none" } | { readonly kind: "error"; readonly tag: string } | undefined {
  if (t?.kind !== "union" || t.variants.length !== 2) return undefined;
  const success = t.variants.find((v) => v.kind === "entity" && v.name === aggName);
  const absent = t.variants.find((v) => v !== success);
  if (!success || !absent) return undefined;
  if (absent.kind === "none") return { kind: "none" };
  if (absent.kind === "entity") return { kind: "error", tag: absent.name };
  return undefined;
}

/** True when a find's route PARSES a request part, and can therefore answer the
 *  wire-validation 422 (`UNPROCESSABLE_ENTITY`).
 *
 *  Two independent sources, and BOTH matter: the find's own declared params
 *  (which ride the query string, each parsed against its declared type), and
 *  the pagination controls a PAGED return injects even when nothing was
 *  declared — `?page=0` on `GET /api/orders` is rejected by the emitted
 *  `min(1)` bound, which is how a param-less `find all` came to answer a 422
 *  its published `[200]` never mentioned (schemathesis F6).
 *
 *  Exported because the DECLARATION and the RUNTIME validator must be the same
 *  predicate: Hono's `emitFindRoute` gates its `request: { query: … }` on this,
 *  so a find cannot grow a validator without growing the declaration (or the
 *  reverse). */
export function findValidatesRequest(find: FindIR): boolean {
  return find.params.length > 0 || pagedReturn(find.returnType) !== null;
}

/** The router-relative fragment of an operation's absolute `path` — what a
 *  backend mounts under its aggregate base: `""` for the collection root
 *  (create / auto-`all`), `"/{id}"`, `"/{id}/<op>"`, `"/<find>"`.  The inverse
 *  of the `aggregateBase` composition, exported so route builders rendering
 *  from this derivation don't each re-split the absolute path (backends that
 *  spell a param `:id` rewrite the braces on top of this). */
export function relativeOpPath(op: ApiOperationIR): string {
  const base = aggregateBase(op.aggregate);
  return op.path === base ? "" : op.path.slice(base.length);
}

/** The success status of a lifted operation — the ladder every backend's
 *  route arm encodes today: create answers `201 {id}`, an operation with no
 *  declared `: T` (and destroy) answers a bodiless `204`, everything else
 *  `200`. */
export function successStatus(op: ApiOperationIR): 200 | 201 | 204 {
  if (op.kind === "create") return 201;
  return op.responseType ? 200 : 204;
}

/** True for the auto-`all` find — the collection-root GET, which several
 *  backends emit through a different arm (paged envelope, no path segment)
 *  than a declared find. */
export function isAllFind(op: ApiOperationIR): boolean {
  return op.kind === "find" && op.find?.name === "all";
}

/** The status-resolution inputs read off a context — for a backend that
 *  derives per aggregate (`deriveAggregateOperations`) rather than through
 *  `deriveContextOperations`. */
export function apiStatusContext(ctx: BoundedContextIR): ApiStatusContext {
  return {
    errorStatusOverrides: ctx.errorStatusOverrides,
    structuralErrorStatuses: ctx.structuralErrorStatuses,
    ...(ctx.explicitRouteSlots ? { explicitRouteSlots: new Set(ctx.explicitRouteSlots) } : {}),
    ...(ctx.readsBeforeWrites ? { readsBeforeWrites: true as const } : {}),
  };
}

/** The STATIC one-segment sub-paths a set of derived operations mounts, each
 *  mapped to the methods it actually serves — `{ by_email: ["GET"] }`.
 *
 *  These are exactly the paths a sibling `/{id}` route can swallow. Every
 *  router here resolves (method, path): `DELETE /api/customers/by_email` finds
 *  no `DELETE /by_email`, matches `DELETE /{id}` with `id = "by_email"`, and
 *  the `{id}` validator answers `422 Invalid UUID` for a path that has no
 *  DELETE at all (schemathesis F8 on node, F18 on python / java / .NET). The
 *  honest answer is 405, and it is the only one that can carry an `Allow` the
 *  caller can act on (RFC 9110 §15.5.6).
 *
 *  Registration order already fixes the SAME-verb case (a static find path is
 *  pushed before `/{id}` by `deriveAggregateOperations`, and every backend
 *  renders that order); only the WRONG-verb case needs a guard.
 *
 *  Only ONE-segment statics are affected: `/{id}/history` and
 *  `/{id}/can_<op>` are two segments with a param in front, so nothing
 *  shadows them and a wrong verb there already reaches the framework's own
 *  405. `extra` carries the static paths a backend mounts OUTSIDE this
 *  derivation (an explicit route's static segment), so the one guard covers a
 *  router's whole static surface rather than the lifted half of it.
 *
 *  Methods are UPPER-CASE — the spelling `Request.method` reports on every
 *  runtime here, so a generated guard compares without re-casing. */
export function staticSubpathMethods(
  ops: readonly ApiOperationIR[],
  extra: readonly (readonly [string, string])[] = [],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const op of ops) {
    const m = /^\/([^/{}]+)$/.exec(relativeOpPath(op));
    if (m) addMethod(out, m[1] as string, op.method);
  }
  for (const [segment, method] of extra) addMethod(out, segment, method);
  return out;
}

/** The same table keyed by ABSOLUTE path (`{ "/api/customers/by_email": ["GET"] }`),
 *  for the backends whose guard sits in the application pipeline rather than in
 *  a per-aggregate router: python's ASGI middleware, .NET's `app.Use`, and the
 *  Spring servlet filter all see the whole request path and have no aggregate
 *  scope to key on. Same predicate, same one-segment rule — only the key
 *  differs, so the two tables cannot drift apart on which paths are guarded. */
export function staticSubpathRoutes(ops: readonly ApiOperationIR[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const op of ops) {
    if (/^\/[^/{}]+$/.test(relativeOpPath(op))) addMethod(out, op.path, op.method);
  }
  return out;
}

/** The explicit `route`s that sit on a STATIC one-segment sub-path of one of
 *  the context's aggregate collections — `route GET "/customers/by_email"` →
 *  `{ aggregate: "Customer", segment: "by_email", method: "GET", path:
 *  "/api/customers/by_email" }`.
 *
 *  Such a route is as exposed to the sibling `/{id}` route as a derived static
 *  path is: a wrong verb on it falls through to `DELETE /{id}` with
 *  `id = "by_email"` and answers the `{id}` validator's 422.  A read served by
 *  `getRoute` or a routed `queryHandler` is exactly this shape, so the
 *  405 guard has to see it as well as the derived operations.
 *
 *  Read off `BoundedContextIR.explicitRouteSlots` — the slots the apis over this
 *  context's subdomain declare — so the guard covers the same explicit set the
 *  derived surface yields to.  A static slot carries no `{}` placeholder, so its
 *  path is the declared one.  Abstract bases mount no `/{id}`, so nothing can
 *  shadow a path under them. */
export function explicitStaticSubpaths(ctx: BoundedContextIR): ExplicitStaticSubpath[] {
  const bases = new Map<string, string>();
  for (const agg of ctx.aggregates)
    if (!agg.isAbstract) bases.set(aggregateSegment(agg.name), agg.name);
  const out: ExplicitStaticSubpath[] = [];
  for (const slot of ctx.explicitRouteSlots ?? []) {
    const space = slot.indexOf(" ");
    const path = slot.slice(space + 1);
    if (!path.startsWith(`${API_BASE_PATH}/`)) continue;
    const m = /^\/([^/{}]+)\/([^/{}]+)$/.exec(path.slice(API_BASE_PATH.length));
    const aggregate = m ? bases.get(m[1] as string) : undefined;
    if (!m || aggregate === undefined) continue;
    out.push({
      aggregate,
      segment: m[2] as string,
      method: slot.slice(0, space).toUpperCase(),
      path,
    });
  }
  return out;
}

/** One explicit route on a static aggregate sub-path (`explicitStaticSubpaths`). */
export interface ExplicitStaticSubpath {
  /** The aggregate whose collection the path sits under. */
  readonly aggregate: string;
  /** The static segment after the collection — `by_email`. */
  readonly segment: string;
  /** UPPER-CASE, like every other entry of the guard tables. */
  readonly method: string;
  /** Absolute — `/api/customers/by_email`. */
  readonly path: string;
}

/** The static one-segment sub-paths a deployable routes, keyed by absolute
 *  path: the table an application-pipeline guard (python, .NET, java) needs.
 *  Only an explicit route can sit on one (`explicitStaticSubpaths`): an
 *  aggregate operation's path is its collection root or starts with `/{id}`. */
export function contextStaticSubpathRoutes(
  contexts: readonly BoundedContextIR[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of contexts.flatMap(explicitStaticSubpaths)) addMethod(out, r.path, r.method);
  return out;
}

function addMethod(table: Record<string, string[]>, key: string, method: string): void {
  const methods = table[key] ?? [];
  const upper = method.toUpperCase();
  if (!methods.includes(upper)) methods.push(upper);
  table[key] = methods;
}
