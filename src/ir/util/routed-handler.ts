// ---------------------------------------------------------------------------
// Routed-handler resolution — the ONE place that answers "does
// `api.<contextSlug>.<handlerName>(…)` name an explicit `route <METHOD> <PATH>
// -> <Context>.<Handler>` binding this compilation emits?".
//
// Shared on purpose by the three readers that must agree:
//   • `src/ir/validate/checks/test-checks.ts`      — is the call addressable?
//   • `src/ir/validate/checks/e2e-route-checks.ts` — does it match the route's
//     own arity / request shape?
//   • `src/system/e2e-render.ts`                   — what request does it emit?
// A second copy of the match is exactly how a validator and an emitter drift
// apart (the `create`-with-no-route case `e2e-route-checks.ts` was minted for),
// so the lookup, the path-token split and the param BINDING all live here and
// the three call sites only decide what to do with the answer.
//
// The binding mirrors what every backend's explicit-route emitter actually
// reads (`src/platform/hono/shared/explicit-handlers/route.ts` `emitRouteHandler`,
// `src/generator/dotnet/explicit-handlers-emit.ts` `emitExplicitRouteController`,
// and their python / java / elixir twins): a handler param whose NAME is a
// `{token}` in the route path binds from the URL; every other param rides the
// JSON request body — except on the paged-run shape and on a bodyless method
// (`GET` / `DELETE` / `HEAD`), where the emitters put them on the query string
// instead (`routedParamSource`).
// ---------------------------------------------------------------------------

import { API_BASE_PATH } from "../../util/api-base.js";
import { resolveErrorStatus } from "../../util/error-defaults.js";
import { lowerFirst, snake } from "../../util/naming.js";
import { routedGates } from "../plan/gate-ladder.js";
import { UPSTREAM_FAILED } from "../plan/ports.js";
import { entryLimits, RATE_LIMITED_STATUS } from "../plan/rate-limit.js";
import { bodyReachesDelete, referencedDeleteAnswer } from "../plan/referenced-delete.js";
import { routeConcurrency } from "../plan/route-concurrency.js";
import { resolveRoute, routeHandler } from "../plan/route-handler.js";
import { bodyCanRepeatKey, uniqueConflictStatus } from "../plan/unique-conflict.js";
import { bodyCallsUpstream } from "../plan/upstream-answer.js";
import { pagedReturn } from "../stdlib/generics.js";
import type {
  ApiIR,
  BoundedContextIR,
  CommandHandlerIR,
  DeployableIR,
  ExprIR,
  FieldIR,
  ParamIR,
  PayloadIR,
  QueryHandlerIR,
  RouteBindIR,
  RouteIR,
  TypeIR,
} from "../types/loom-ir.js";
import { workflowCanAnswerNotFound } from "../types/queries.js";
import { aggregateSegment, explicitRouteSlot, routeSlot } from "./api-surface.js";
import { bytesType } from "./bytes-type.js";
import { emitsRestCreate } from "./canonical-lifecycle.js";
import { requestRecordFor, routedAbsenceAnswers404 } from "./handler-contracts.js";
import { pagingControls } from "./paged-run.js";
import { routePathTokens } from "./route-path.js";
import { savePreconditionsOf } from "./save-preconditions.js";
import { walkWorkflowStmtsDeep } from "./walk.js";
import { wireStatus } from "./wire-policy.js";

/** Where a routed value rides: the path, the query string, the JSON body, or —
 *  for a field a `send` route's binding block names — the raw request body,
 *  one request header, a form field or a multipart part. */
export type RoutedParamSource = "path" | "body" | "query" | "raw-body" | "header" | "form" | "part";

export interface RoutedHandlerBinding {
  readonly param: ParamIR;
  readonly source: RoutedParamSource;
}

export interface RoutedHandlerTarget {
  readonly apiName: string;
  readonly route: RouteIR;
  readonly context: BoundedContextIR;
  readonly handler: CommandHandlerIR | QueryHandlerIR;
  readonly handlerKind: "command" | "query";
  /** One entry per declared param, in DECLARED order — which is also the
   *  positional order a `test e2e` call passes its arguments in. */
  readonly bindings: readonly RoutedHandlerBinding[];
}

/** `GET`/`DELETE` carry no request body (`fetch` refuses one), so a handler
 *  param that is not path-bound rides their query string. */
const BODYLESS_METHODS = new Set(["GET", "DELETE", "HEAD"]);

/** The paged-run shape the route emitters special-case: a `queryHandler`
 *  returning `<Agg> paged`, whose non-path params ride the QUERY STRING
 *  beside `page`/`pageSize`/`sort`/`dir` rather than a body. */
export function isPagedRun(h: CommandHandlerIR | QueryHandlerIR): boolean {
  const t = (h as QueryHandlerIR).returnType;
  return !!t && t.kind === "genericInstance" && t.ctor === "paged";
}

/** The apis a BACKEND deployable serves, in declaration order. */
export function apisServedBy(d: DeployableIR, apis: readonly ApiIR[]): ApiIR[] {
  const want = new Set(d.serves ?? []);
  return apis.filter((a) => want.has(a.name));
}

/** Spellings a `test e2e` body may use for a bounded-context / handler name.
 *  Deliberately the same shapes the aggregate slug accepts (`lowerFirst` and
 *  `snake`), so one rule covers every magic receiver. */
const matchesName = (name: string, slug: string): boolean =>
  name === slug || lowerFirst(name) === slug || snake(name) === slug;

/**
 * Resolve `api.<contextSlug>.<handlerSlug>(…)` to the routed handler it names.
 *
 * Resolution requires ALL THREE of: a bounded context on this deployable, a
 * command/query handler declared in it, and a `route … -> <Ctx>.<Handler>`
 * binding in an api the deployable serves.  Requiring the ROUTE is what keeps
 * this from shadowing an aggregate whose slug collides with a context name: a
 * handler with no route has no HTTP surface to drive, so it is not addressable
 * and the caller falls through to its ordinary aggregate error.
 */
export function resolveRoutedHandler(
  contextSlug: string,
  handlerSlug: string,
  contexts: readonly BoundedContextIR[],
  apis: readonly ApiIR[],
): RoutedHandlerTarget | undefined {
  for (const api of apis) {
    for (const route of api.routes) {
      const resolved = resolveRoute(route, contexts);
      if (!resolved) continue;
      const { context: ctx, routed } = resolved;
      if (!matchesName(ctx.name, contextSlug)) continue;
      if (!matchesName(routed.handler.name, handlerSlug)) continue;
      return {
        apiName: api.name,
        route,
        context: ctx,
        handler: routed.handler,
        handlerKind: routed.kind,
        bindings: bindParams(routed.handler, route),
      };
    }
  }
  return undefined;
}

/** Where one handler param (or request-record field) named `name` rides on
 *  `route`: the URL when it is a `{token}` of the path; else the query string
 *  on the paged-run shape or a bodyless method (`GET` / `DELETE` / `HEAD`,
 *  which `fetch` cannot give a body); else the JSON body.  A single-row read
 *  routed this way (`getHandler`) answers on the same URL a declared find's
 *  `GET /<aggs>/<find>?<param>=…` did.  Every backend's explicit-route emitter
 *  binds by this rule. */
export function routedParamSource(name: string, route: RouteIR, paged: boolean): RoutedParamSource {
  const bound = routeBindOf(route, name);
  if (bound) return bound.source;
  if (routePathTokens(route.path).includes(name)) return "path";
  if (paged || BODYLESS_METHODS.has(route.method.toUpperCase())) return "query";
  return "body";
}

/** The name record field `name` carries on the wire: the name its binding
 *  gives it (`text: query "q"` rides as `q`), else its own.  Undefined for a
 *  raw body, which has no name. */
export function routedWireName(name: string, route: RouteIR): string | undefined {
  const bound = routeBindOf(route, name);
  if (!bound) return name;
  return bound.source === "raw-body" ? undefined : bound.wire;
}

/** True when a `send` route's body is a form: a field is bound to a `form`
 *  field or a multipart `part`.  A `part` makes it `multipart/form-data`;
 *  `form` alone, `application/x-www-form-urlencoded`. */
export function routeFormBody(route: RouteIR): "urlencoded" | "multipart" | undefined {
  if (route.binding.kind !== "send") return undefined;
  const sources = new Set(route.binding.binds.map((b) => b.source));
  if (sources.has("part")) return "multipart";
  return sources.has("form") ? "urlencoded" : undefined;
}

/** The binding-block entry naming record field `name` on a `send` route, if
 *  any (`{ payload: raw body, signature: header "X-Signature" }`). */
function routeBindOf(route: RouteIR, name: string): RouteBindIR | undefined {
  return route.binding.kind === "send"
    ? route.binding.binds.find((b) => b.field === name)
    : undefined;
}

/** The status a raw body over its field's `bytes(max: N)` answers: the route
 *  stops reading at the maximum (ruling 856).  A base64 `bytes` in a JSON body
 *  over its maximum is a field rejection (422) instead. */
export const RAW_BODY_TOO_LARGE = 413;

/** The problem code a redirect answers with the internal 500 when its
 *  Location is outside the request's origin and the deployable's `origins:`. */
export const REDIRECT_NOT_ALLOWED_CODE = "problem.redirect-not-allowed";

/** The refusal code that 413 carries. */
export const RAW_BODY_TOO_LARGE_CODE = "problem.content-too-large";

/** True when a `send` route reads bytes off the request body up to a maximum:
 *  a field bound to the raw body (the body is then that field's bytes, not
 *  JSON) or to a multipart part.  Such a route answers 413 past the maximum. */
export function routeTakesRawBody(route: RouteIR): boolean {
  return (
    route.binding.kind === "send" &&
    route.binding.binds.some((b) => b.source === "raw-body" || b.source === "part")
  );
}

/** Per-param wire source, in declared order.  See the file header for why this
 *  mirrors the emitters rather than restating the wire in its own words. */
function bindParams(
  handler: CommandHandlerIR | QueryHandlerIR,
  route: RouteIR,
): RoutedHandlerBinding[] {
  const paged = isPagedRun(handler);
  return handler.params.map((param) => ({
    param,
    source: routedParamSource(param.name, route, paged),
  }));
}

/** Every `api.<ctx>.<handler>(…)` spelling this deployable answers — the
 *  "Available:" tail of an unresolved-call diagnostic. */
export function routedHandlerCallHints(
  contexts: readonly BoundedContextIR[],
  apis: readonly ApiIR[],
): string[] {
  const out: string[] = [];
  for (const api of apis) {
    for (const route of api.routes) {
      const resolved = resolveRoute(route, contexts);
      if (!resolved) continue;
      out.push(
        `api.${lowerFirst(resolved.context.name)}.${lowerFirst(resolved.routed.handler.name)}`,
      );
    }
  }
  return [...new Set(out)].sort();
}

/** One wire value a routed handler's route parses: a handler param, or one
 *  field of a `command`/`query` record param (a record binds field by field,
 *  each from where an equivalent flat param would ride). */
export interface RoutedRequestSlot {
  readonly name: string;
  readonly type: TypeIR;
  readonly source: RoutedParamSource;
  /** The name the value carries on the wire (`routedWireName`): the field's
   *  own unless its binding names another.  The raw body's is the field's. */
  readonly wire: string;
  /** The record field's declared default: the value may be left off the wire. */
  readonly default?: ExprIR;
}

/** How one handler param binds from the request: a flat param is one slot;
 *  a `command` / `query` record param is one slot per field, and the handler
 *  sees the record rebuilt from them.  `record` names the record then. */
export interface RoutedParamBinding {
  readonly param: ParamIR;
  readonly record?: string;
  readonly slots: readonly RoutedRequestSlot[];
}

/** Every handler param of `h` with the wire slots `route` parses for it, in
 *  declared order.  A paged run reads its non-path slots from the query
 *  string beside `page` / `pageSize` / `sort` / `dir`; a record field that
 *  declares one of those is the control itself (`pagingControls`), so it is no
 *  slot of its own.  Every backend's explicit-route and paged-run emitter binds
 *  by this. */
export function routedParamBindings(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): RoutedParamBinding[] {
  const paged = routedPagedRun(h);
  const controls = paged ? pagingControls(h as QueryHandlerIR) : [];
  return h.params.map((p) => {
    const rec = requestRecordFor(p.type, ctx);
    const fields: readonly { name: string; type: TypeIR; default?: ExprIR }[] = rec
      ? rec.fields.filter((f) => !controls.includes(f.name))
      : [p];
    const slots = fields.map((f) => ({
      name: f.name,
      type: f.type,
      source: routedParamSource(f.name, route, paged),
      wire: routedWireName(f.name, route) ?? f.name,
      ...(rec && f.default ? { default: f.default } : {}),
    }));
    return rec ? { param: p, record: rec.name, slots } : { param: p, slots };
  });
}

/** Every wire value `route` parses for handler `h`, in declared order.  Empty
 *  for a param-less handler, whose route parses nothing. */
function routedRequestSlots(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): RoutedRequestSlot[] {
  return routedParamBindings(route, h, ctx).flatMap((b) => b.slots);
}

/** The paged-run route shape: a DSL-bodied `queryHandler` returning
 *  `<Agg> paged`, whose route parses `page` / `pageSize` / `sort` / `dir` on
 *  top of its own params.  An extern handler's body is not the `Repo.run`
 *  the paged route is built around, so it binds like any other handler. */
export function routedPagedRun(h: CommandHandlerIR | QueryHandlerIR): boolean {
  return !h.extern && !!h.returnType && pagedReturn(h.returnType) !== null;
}

/** Whether `route` takes over the derived create slot of one of `ctx`'s
 *  aggregates.  A derived create reads an optional JSON body and refuses a
 *  foreign content type, and a route that stands in for it answers alike even
 *  when its handler takes no parameter; every other parameterless route reads
 *  no body and accepts any request. */
export function claimsDerivedCreate(route: RouteIR, ctx: BoundedContextIR): boolean {
  if (route.method.toUpperCase() !== "POST") return false;
  const slot = explicitRouteSlot(route);
  return ctx.aggregates.some(
    (agg) =>
      !agg.isAbstract &&
      emitsRestCreate(agg) &&
      routeSlot("post", `${API_BASE_PATH}/${aggregateSegment(agg.name)}`) === slot,
  );
}

/** Whether `route` reads a JSON request body: a handler param (or a record
 *  field) rides it, or the route stands in for the derived create.  A route that
 *  reads none answers any request, whatever its content type, and declares
 *  neither the malformed-body 400 nor the media-type 415. */
export function routeReadsBody(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): boolean {
  if (routedPagedRun(h)) return false;
  return (
    routedRequestSlots(route, h, ctx).some((s) => s.source === "body") ||
    (!h.extern && claimsDerivedCreate(route, ctx))
  );
}

/** What a handler body can answer beyond the request's shape: each fact is a
 *  producer found in the body, so the declared statuses are the ones the route
 *  can raise and no others.  An extern handler's body is the author's, so only
 *  the not-found rung — which its load raises — is assumed. */
interface BodyAnswers {
  /** A must-exist read or a `notFound` statement raises the not-found rung. */
  readonly notFound: boolean;
  /** An operation with a `when` gate refuses in the wrong state. */
  readonly stateGate: boolean;
  /** A repository delete raises the referenced-in-use conflict. */
  readonly referencedInUse: boolean;
  /** The statuses of the `else` errors of the save-time preconditions guarding
   *  the writes the body makes. */
  readonly saveErrors: readonly number[];
}

function bodyAnswers(h: CommandHandlerIR | QueryHandlerIR, ctx: BoundedContextIR): BodyAnswers {
  if (h.extern) {
    return {
      notFound: true,
      stateGate: false,
      referencedInUse: false,
      saveErrors: [],
    };
  }
  let stateGate = false;
  let referencedInUse = false;
  const saveErrors: number[] = [];
  const aggregate = (name: string) => ctx.aggregates.find((a) => a.name === name);
  const guardedWrite = (aggName: string, write: "update" | "delete"): void => {
    const agg = aggregate(aggName);
    for (const p of agg ? savePreconditionsOf(agg, write) : []) {
      saveErrors.push(resolveErrorStatus(p.error, ctx.errorStatusOverrides));
    }
  };
  for (const top of h.statements) {
    // One independent test per producer: each visits every reachable statement
    // and reacts to the kinds it knows.
    walkWorkflowStmtsDeep(top, (st) => {
      if (st.kind === "op-call") {
        const op = aggregate(st.aggName)?.operations.find((o) => o.name === st.op);
        if (op?.when) stateGate = true;
        guardedWrite(st.aggName, "update");
      }
      if (st.kind === "repo-delete") {
        referencedInUse = true;
        guardedWrite(st.aggName, "delete");
      }
    });
  }
  return {
    notFound: workflowCanAnswerNotFound({ statements: h.statements }, ctx),
    stateGate,
    referencedInUse,
    saveErrors,
  };
}

/** The error statuses a routed handler's route declares, ascending — the one
 *  set every backend publishes for it, derived from what the route parses and
 *  what its handler can raise (a derived route of the same shape declares the
 *  same set):
 *   - 400 and 415 where a JSON body is read (the media-type guard and the body
 *     parse run only then);
 *   - the context's not-found status (`httpStatus NotFound` resolved), where
 *     the body loads a row that may be absent, or the route refuses the
 *     `null` of a single-row `T?` result (`routedAbsenceAnswers404`);
 *   - 403 where the body refuses a caller (`routedGates`: its own
 *     `requires`, its call-site gates, a query's by-id read deny);
 *   - 409 where the route reads `If-Match` (`routeConcurrency`) and where an
 *     operation's `when` refuses;
 *   - the context's `ReferencedInUse` status where the body reaches a delete
 *     of a row another row can still name, itself or through a `send`
 *     (`referenced-delete.ts`);
 *   - the context's `UniquenessConflict` status where the body writes a row
 *     under a `unique (…)` key (`unique-conflict.ts`);
 *   - 422 where any request part is parsed — a typed path / query param, a
 *     body field, or a paged run's `page` / `pageSize` — since a value that
 *     fails its type answers the shared wire-validation 422, and for every
 *     command, whose body can refuse on the domain floor.  A param-less,
 *     un-paged query parses nothing and declares none;
 *   - 502 on a live backend where the body calls a port or sends a mail. */
export function routedErrorStatuses(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): number[] {
  const paged = routedPagedRun(h);
  const slots = routedRequestSlots(route, h, ctx);
  const hasBody = routeReadsBody(route, h, ctx);
  const validates = paged || slots.length > 0;
  const isQuery = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR);
  const answers = bodyAnswers(h, ctx);
  const routed = routeHandler(route, ctx);
  const gated = routed !== undefined && routedGates(routed, ctx).length > 0;
  const overrides = ctx.structuralErrorStatuses;
  const statuses = [
    ...(hasBody ? [wireStatus("malformed-body"), wireStatus("unsupported-media-type")] : []),
    ...(answers.notFound || routedAbsenceAnswers404(h, ctx)
      ? [wireStatus("not-found", overrides)]
      : []),
    ...(gated ? [wireStatus("forbidden", overrides)] : []),
    ...(answers.stateGate ? [wireStatus("state-gate", overrides)] : []),
    ...(answers.referencedInUse || (!h.extern && bodyReachesDelete(h.statements, [ctx]))
      ? [referencedDeleteAnswer(ctx).status]
      : []),
    ...(!h.extern && bodyCanRepeatKey(h.statements, [ctx])
      ? [uniqueConflictStatus(ctx.structuralErrorStatuses)]
      : []),
    ...answers.saveErrors,
    ...(validates ? [wireStatus("field-invalid")] : []),
    ...(isQuery ? [] : [wireStatus("domain-floor", overrides)]),
    ...(routeConcurrency(route, ctx, h)?.readsIfMatch ? [wireStatus("version-conflict")] : []),
    ...(routeTakesRawBody(route) ? [RAW_BODY_TOO_LARGE] : []),
    ...(ctx.readsBeforeWrites && bodyCallsUpstream(h.statements) ? [UPSTREAM_FAILED.status] : []),
    ...(entryLimits(h, ctx).length > 0 ? [RATE_LIMITED_STATUS] : []),
  ];
  return [...new Set(statuses)].sort((a, b) => a - b);
}

/** How a route's `reply { … }` block lays the handler's result record on the
 *  response: the field that is the raw body (with its media type), the fields
 *  that are headers, the attachment's file-name field, and the fields left on
 *  the JSON body.  Undefined for a route with no reply block, or one whose
 *  handler returns no declared record (refused by `loom.route-reply`).  The
 *  reference document and every renderer read this one plan. */
export interface RouteReplyPlan {
  readonly record: PayloadIR;
  readonly rawBody?: {
    readonly field: string;
    readonly mediaType: string;
    readonly bytes: boolean;
  };
  readonly headers: readonly {
    readonly field: string;
    readonly header: string;
    readonly type: TypeIR;
  }[];
  readonly attachment?: string;
  /** The fields a JSON body carries; empty under a raw body. */
  readonly jsonFields: readonly FieldIR[];
}

export function routeReplyPlan(
  route: RouteIR,
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): RouteReplyPlan | undefined {
  if (route.binding.kind !== "send" || route.binding.reply.length === 0) return undefined;
  const t = (h as QueryHandlerIR).returnType;
  if (t?.kind !== "entity" || (t.declKind !== "response" && t.declKind !== "payload"))
    return undefined;
  const record = ctx.payloads.find((p) => p.name === t.name && !p.variants);
  if (!record) return undefined;
  const typeOf = (name: string): TypeIR | undefined =>
    record.fields.find((f) => f.name === name)?.type;
  let rawBody: RouteReplyPlan["rawBody"];
  let attachment: string | undefined;
  const headers: { field: string; header: string; type: TypeIR }[] = [];
  for (const b of route.binding.reply) {
    const type = typeOf(b.field);
    if (!type) continue;
    if (b.target === "raw-body")
      rawBody = { field: b.field, mediaType: b.mediaType, bytes: !!bytesType(type) };
    else if (b.target === "header") headers.push({ field: b.field, header: b.header, type });
    else attachment = b.field;
  }
  const bound = new Set(route.binding.reply.map((b) => b.field));
  return {
    record,
    ...(rawBody ? { rawBody } : {}),
    headers,
    ...(attachment ? { attachment } : {}),
    jsonFields: rawBody ? [] : record.fields.filter((f) => !bound.has(f.name)),
  };
}
