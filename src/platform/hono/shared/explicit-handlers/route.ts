// The `app.openapi(createRoute(…))` registration of one routed handler.

import { ref } from "../../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../../generator/_imports/ts.js";
import { renderHonoLogCall } from "../../../../generator/_obs/render-hono.js";
import { requestComponentNamer } from "../../../../generator/_openapi/request-component-names.js";
import { opUnionResponses } from "../../../../generator/_payload/union-wire.js";
import {
  camelId,
  DOMAIN_NAMES,
  opHandler,
  SCHEMA_NAMES,
  tsRepoHandle,
} from "../../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import { aggregateWireRef } from "../../../../generator/typescript/aggregate-wire-names.js";
import { HISTORY_PAGE_SCHEMA } from "../../../../generator/typescript/emit/audit-history.js";
import {
  renderCacheHit,
  renderCacheStore,
} from "../../../../generator/typescript/emit/by-id-cache.js";
import { historyPageReaderRef } from "../../../../generator/typescript/emit/history-query.js";
import { EVENT_STREAM_METHOD } from "../../../../generator/typescript/event-stream-read.js";
import {
  authModule,
  contextModules,
  NODE_MODULES,
  routesModule,
} from "../../../../generator/typescript/layout.js";
import { openRepository } from "../../../../generator/typescript/open-repository.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { tsNotFoundThrow } from "../../../../generator/typescript/wire-policy-ts.js";
import { branchAnswer } from "../../../../ir/plan/branch-answer.js";
import { cachedHandlerRead } from "../../../../ir/plan/cache.js";
import { dispatchedRecord } from "../../../../ir/plan/command-bus.js";
import { crossOrgEmits } from "../../../../ir/plan/cross-org-emit.js";
import { commandHandlerKey } from "../../../../ir/plan/effect-key.js";
import { requiresSignIn } from "../../../../ir/plan/entry-surface.js";
import { bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import { type HatchHost, handlerHatch } from "../../../../ir/plan/handler-hatch.js";
import {
  bodyIsolation,
  bodyPorts,
  byIdLoadScope,
  handlerNeedsCurrentUser,
  handlerScope,
  savesOwedAtExit,
} from "../../../../ir/plan/index.js";
import { aggregateWireMasked } from "../../../../ir/plan/mask-points.js";
import { pageMethodName } from "../../../../ir/plan/query-method.js";
import { entryLimits } from "../../../../ir/plan/rate-limit.js";
import {
  pagedRunReadTakesCurrentUser,
  pagedRunUsesCurrentUser,
} from "../../../../ir/plan/read-principal.js";
import { handlerPatchedTypes, routedRequestSlot } from "../../../../ir/plan/request-slot.js";
import { handlerConcurrency, routeConcurrency } from "../../../../ir/plan/route-concurrency.js";
import { routeSuccess } from "../../../../ir/plan/route-success.js";
import {
  serverDefaultedFields,
  serverDefaultsReadPrincipal,
} from "../../../../ir/plan/server-default.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
} from "../../../../ir/stdlib/generics.js";
import type {
  ApiIR,
  EnrichedBoundedContextIR,
  ExprIR,
  QueryHandlerIR,
  RouteIR,
  TypeIR,
} from "../../../../ir/types/loom-ir.js";
import { peelNullable, wireTypeInfo } from "../../../../ir/types/wire-types.js";
import { bytesType } from "../../../../ir/util/bytes-type.js";
import { entryResult } from "../../../../ir/util/entry-result.js";
import {
  normalizeHandlerReturn,
  requestRecordFor,
  routedAbsenceAnswers404,
} from "../../../../ir/util/handler-contracts.js";
import { bodyCreatesNeedCurrentUser } from "../../../../ir/util/op-gates.js";
import {
  pagedRowRead,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGates,
  pagedRunSortColumns,
  pagedRunSortDefault,
  requirePagedRunStmt,
} from "../../../../ir/util/paged-run.js";
import {
  claimsDerivedCreate,
  type RoutedParamSource,
  routedParamBindings,
  routedParamSource,
  routedWireName,
  routeFormBody,
  routeReplyPlan,
} from "../../../../ir/util/routed-handler.js";
import { workflowEmits } from "../../../../ir/util/walk.js";
import { reasonPhrase, successPhrase } from "../../../../ir/util/wire-policy.js";
import { writeScopeContext } from "../../../../ir/util/write-scope-guards.js";
import { FIND_ABSENT_DETAIL } from "../../../../util/repository-contract.js";
import { ROW_VERSION_FIELD } from "../../../../util/row-version.js";
import { commandMiddlewareLines } from "../command-entry.js";
import { requestKeyBase } from "../effect-key-builder.js";
import {
  answerEmptyLine,
  answered,
  answeredId,
  answeredPage,
  answerLines,
  answerSchema,
  answersMasked,
  answersRaw,
  refusalAnswers,
} from "../handler-answer.js";
import { handlerAnnouncer } from "../handler-history.js";
import { answeredSend, readsLocal, rowReads, sentLocal } from "../handler-reads.js";
import {
  failureArms,
  hatchCtxName,
  hatchDeclaredErrors,
  hatchRequestName,
  renderHatchWrapper,
} from "../hatch-wrapper.js";
import { bodyZod } from "../record-body.js";
import { answersReferencedDelete } from "../referenced-delete.js";
import {
  requiredParam,
  SORT_DIR_ZOD,
  serverDefaultCoalesce,
  txWrapperCall,
  wireToDomainExpr,
  zodFor,
} from "../routes-builder.js";
import {
  bodySends,
  carriedLetLines,
  collectReposForWorkflow,
  dispatchWorkflowEvents,
  entryErrorAnswer,
  honoWorkflowStmtTarget,
  mergeHandlerReadRepoRepos,
  NO_CROSS_ORG,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  sendsNeedUser,
  takeLine,
  transactionOpts,
} from "../workflow-builder.js";
import type { SentRecord } from "../workflow-send-builder.js";
import {
  CONCURRENCY_CARRIER_TS,
  concurrencyLines,
  countedEntry,
  type DispatchBlock,
  dispatchFunction,
  dispatchName,
  entryArg,
  entryGatePlan,
  entryHandlerBody,
  NO_RECORDS,
} from "./dispatch.js";
import { IDENT, pathParamZod, sortZod, wireKey } from "./request.js";
import {
  answersObject,
  declaredAnswer,
  entityPagedReturn,
  entrySuccessAnswer,
  externProjection,
  maskBind,
  replyResponseZod,
  replySpecLiteral,
  returnEntity,
  returnedInstanceRead,
  routedProblemResponseLines,
} from "./responses.js";
import {
  type CacheHost,
  CURRENT_USER_BIND,
  cachedIdExpr,
  externImplRef,
  type Handler,
  handlerEntryKey,
  handlerKebab,
} from "./shared.js";

/** Emit the `app.openapi(...)` block for a paged-run queryHandler (`queryHandler
 *  H(...): <Agg> paged { let r = Repo.run(<Criterion>(args)); return r }`).  A
 *  paged read is a GET: the handler's own params become QUERY params (path
 *  tokens stay path params) joined by the `page`/`pageSize`/`sort`/`dir`
 *  pagination controls; the body calls the synthesized paged FIND repo method
 *  (`findAllBy<Criterion>`) and returns the envelope with items wire-projected.
 *  The 200 body declares the named `<Carrier>Paged` schema the reference
 *  contract names (imported from the aggregate routes file that exports it, or
 *  declared in the api file when no derived find does); the body stays the plain
 *  JSON envelope, cast to that schema's inferred type. */
function emitPagedRunHandler(
  apiName: string,
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const method = route.method.toLowerCase();
  // A row read (`let e = X.events(id)`, `let h = X.history(id)`) pages one row's
  // stored records oldest first: the route takes `page` / `pageSize` only.
  const stream = pagedRowRead(h);
  // Otherwise the returned value is a `let`-ref bound to a `Repo.run(<Criterion>)`
  // (synthCriterion) statement — the shape enrich synthesized the paged FIND
  // for.  Locate it to recover the repo/aggregate + the paged find method name
  // (`retrievalName` = `findAllBy<Criterion>`) + the criterion args.
  const run = stream ? undefined : requirePagedRunStmt(h, ctx.name);
  // Each param's wire slots, from the shared binding: path tokens stay path
  // params; every other slot (a flat param, or a field of a `query` record
  // param) rides the query string beside the pagination controls.
  const bindings = routedParamBindings(route, h, ctx);
  const slots = bindings.flatMap((b) => b.slots);
  const pathParams = slots.filter((s) => s.source === "path");
  const queryParams = slots.filter((s) => s.source !== "path");
  // The request-wire local is `__query` when a handler param is itself named
  // `query` (a `query` record param), so the two never share a declaration.
  const wireVar = h.params.some((p) => p.name === "query") ? "__query" : "query";
  const out: string[] = [];
  out.push(`app.openapi(`);
  out.push(`  createRoute({`);
  out.push(`    method: "${method}",`);
  out.push(`    path: "${route.path}",`);
  out.push(`    tags: ["${apiName}"],`);
  out.push(`    operationId: "${camelId(opHandler(h.name))}",`);
  out.push(...commandMiddlewareLines(ctx, handlerEntryKey(h, ctx), "    "));
  const reqParts: string[] = [];
  if (pathParams.length > 0) {
    reqParts.push(
      `params: z.object({ ${pathParams.map((p) => `${p.name}: ${pathParamZod(p.type, ctx)}`).join(", ")} })`,
    );
  }
  const queryFields = [
    ...queryParams.map((p) => {
      const parse = zodFor(p.type, "query");
      return `${p.name}: ${p.default && p.type.kind !== "optional" ? `${parse}.optional()` : requiredParam(parse, p.type)}`;
    }),
    // Declared upper bounds — see the sibling paged-find schema in
    // routes-builder.ts (schemathesis F4).
    `page: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE}).default(${PAGED_DEFAULT_PAGE})`,
    `pageSize: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE_SIZE}).default(${PAGED_DEFAULT_PAGE_SIZE})`,
    ...(run
      ? [
          `sort: ${sortZod(pagedRunSortColumns(h, ctx))}.default(${JSON.stringify(pagedRunSortDefault(h, ctx))})`,
          `dir: ${SORT_DIR_ZOD}`,
        ]
      : []),
  ];
  reqParts.push(`query: z.object({ ${queryFields.join(", ")} })`);
  out.push(`    request: { ${reqParts.join(", ")} },`);
  out.push(`    responses: {`);
  const pagedName = entityPagedReturn(h, ctx)?.name;
  const historyPage =
    stream?.kind === "history-let"
      ? ref(tsNamed(NODE_MODULES.entityHistory, HISTORY_PAGE_SCHEMA))
      : undefined;
  const pagedCast = pagedName ? ` as unknown as z.infer<typeof ${pagedName}>` : "";
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: ${historyPage ?? (pagedName ? answerSchema(pagedName, stream ? undefined : h.returnType, ctx) : "z.unknown()")} } } },`,
  );
  out.push(...routedProblemResponseLines(route, h, ctx));
  out.push(`    },`);
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  if (pathParams.length > 0) out.push(`    const params = __c.req.valid("param");`);
  out.push(`    const ${wireVar} = __c.req.valid("query");`);
  const paramExprs = new Map<string, string>();
  const wireRead = (s: { name: string; source: RoutedParamSource }): string =>
    s.source === "path" ? `params.${s.name}` : `${wireVar}.${s.name}`;
  for (const b of bindings) {
    const local = DOMAIN_NAMES.ts.binding(b.param.name);
    if (b.record) {
      const fields = b.slots
        .map((s) => {
          const value = wireToDomainExpr(wireRead(s), s.type, ctx);
          const filled =
            s.default && s.source !== "path"
              ? serverDefaultCoalesce(wireRead(s), value, s.default)
              : value;
          return `${DOMAIN_NAMES.ts.field(s.name)}: ${filled}`;
        })
        .join(", ");
      out.push(`    const ${local} = { ${fields} };`);
    } else {
      const s = b.slots[0]!;
      out.push(`    const ${local} = ${wireToDomainExpr(wireRead(s), s.type, ctx)};`);
    }
    paramExprs.set(b.param.name, local);
  }
  // The handler's `requires` gates (`pagedHandler(requires:)` splices one) —
  // a 403 before the read, rendered through the shared workflow stmt target.
  const gates = pagedRunGates(h);
  if (pagedRunUsesCurrentUser(h, ctx)) {
    out.push(
      `    const currentUser = (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User }).get("currentUser");`,
    );
  }
  out.push(
    ...renderWorkflowStmtChunks(
      gates,
      honoWorkflowStmtTarget(
        ctx,
        bodyGatePlan(gates, ctx, "request"),
        paramExprs,
        byIdLoadScope({ statements: gates, savesAtExit: [] }, ctx),
        "db",
        "this",
      ),
      "    ",
    ).flat(),
    ...(h.rateLimit ? [takeLine(h.rateLimit, ctx, paramExprs, "    ")] : []),
  );
  if (stream?.kind === "history-let") {
    // The aggregate's history read, a page at a time: the row resolves
    // through the entity read (absent or out of scope → `null` → the getById
    // 404), and actors are resolved as the whole trail's are.
    const agg = ctx.aggregates.find((a) => a.name === stream.aggName);
    if (!agg) throw new Error(`internal: history read over unknown aggregate '${stream.aggName}'`);
    const id = renderExprWithParams(stream.id, paramExprs, "this");
    out.push(
      `    const result = await ${historyPageReaderRef(agg)}(db, ${id}, ${wireVar}.page, ${wireVar}.pageSize);`,
      `    if (!result) ${tsNotFoundThrow(agg.name, id)}`,
      ...answerLines("result", 200),
      `  },`,
      `);`,
    );
    return out;
  }
  if (stream) {
    // The row resolves through the entity read first (absent or out of scope
    // → `null` → the getById 404), then one page of its stored events.
    const repoVar = tsRepoHandle(stream.repoName);
    const id = renderExprWithParams(stream.id, paramExprs, "this");
    out.push(
      `    const ${repoVar} = ${openRepository(`${stream.aggName}Repository`, "db", "events")};`,
    );
    out.push(
      `    const result = await ${repoVar}.${EVENT_STREAM_METHOD}(${id}, ${wireVar}.page, ${wireVar}.pageSize);`,
    );
    out.push(`    if (!result) ${tsNotFoundThrow(stream.aggName, id)}`);
    out.push(`    return __c.json(result${pagedCast}, 200);`);
    out.push(`  },`);
    out.push(`);`);
    return out;
  }
  if (!run) throw new Error(`internal: paged queryHandler '${h.name}' has no run`);
  const repoVar = tsRepoHandle(run.repoName);
  out.push(`    const ${repoVar} = ${openRepository(`${run.aggName}Repository`, "db", "events")};`);
  // Criterion args (handler params passed to the criterion) + the pagination
  // controls → the paged FIND method call.
  const critArgs = pagedRunArgs(run).map((a) => renderExprWithParams(a, paramExprs, "this"));
  const callArgs = [
    ...critArgs,
    `${wireVar}.page`,
    `${wireVar}.pageSize`,
    `${wireVar}.sort`,
    `${wireVar}.dir`,
    ...(pagedRunReadTakesCurrentUser(h, ctx) ? ["currentUser"] : []),
  ].join(", ");
  out.push(
    `    const result = await ${repoVar}.${pageMethodName(ctx, run.aggName, pagedRunFindName(run))}(${callArgs});`,
  );
  const runMasked = !!ctx.aggregates.find((a) => a.name === run.aggName && aggregateWireMasked(a));
  out.push(...maskBind(runMasked, "route"));
  out.push(...answerLines(answeredPage(run.aggName, "result", ctx), 200));
  out.push(`  },`);
  out.push(`);`);
  return out;
}

/** One explicit route.  A route with a `reply { … }` block answers through
 *  `replyWith`, which lays the result record on the response by the route's
 *  reply plan (`routeReplyPlan`), and declares the plan's success response. */
export function emitRouteHandler(
  api: Pick<ApiIR, "name" | "routeStatuses">,
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  usingMikro: boolean,
  /** Receives the `dispatch<Record>` entry this handler's body becomes. */
  dispatchSink: DispatchBlock[] = [],
  /** The hosting deployable: the hand-written handler's plan reads it to
   *  decide whether the caller is on `ctx`. */
  hatchHost: HatchHost | undefined = undefined,
  /** Receives each request component this route's body names, with the
   *  aggregate routes file that declares it. */
  requestImports: Map<string, string> = new Map(),
  /** The system and deployable the route is served on: the cache plan reads
   *  them to decide whether the route answers the cached by-id read.  Absent
   *  for a dispatch entry, which is never the request door. */
  cacheHost: CacheHost | undefined = undefined,
  /** `--trace`: log the request body's keys (`wire_in`) and the answer's
   *  (`wire_out`), as the aggregate routes do. */
  emitTrace = false,
  /** The route reaches a workflow start (`routedStart`): the body is the
   *  workflow's, run through its record's `dispatch<Record>`. */
  start?: { readonly dispatch: SentRecord; readonly whole: boolean },
  /** The records a handler's `send` of a query dispatches.  A query commits
   *  nothing, so it needs no database here: its dispatch takes its own. */
  records: ReadonlyMap<string, SentRecord> = NO_RECORDS,
): string[] {
  // Whether the route's caller is resolved: a deployable with no sign-in emits
  // no principal module, so a body there is handed no principal.
  const hostPrincipal =
    hatchHost === undefined || requiresSignIn(hatchHost.deployable, hatchHost.sys);
  // The emits of the body that raise their event across tenants.
  const tenancyHost = cacheHost?.sys ?? hatchHost?.sys;
  const routeCrossOrg = tenancyHost ? crossOrgEmits(tenancyHost, h.statements) : NO_CROSS_ORG;
  // paged-run queryHandler: `queryHandler H(...): <Agg> paged { let r =
  // Repo.run(<Criterion>(args)); return r }`.  Handled before the generic path
  // (whose `returnEntity` → `wireTypeInfo` can't render a `paged` generic
  // carrier).  Calls the paged FIND method enrichment synthesizes onto the
  // aggregate's repository: the route exposes page/pageSize/sort/dir
  // + the handler's own params, calls `repo.findAllBy<Criterion>(...)`, and
  // returns the `{items,page,pageSize,total,totalPages}` envelope, each
  // item serialized.
  if (!h.extern && h.returnType && pagedReturn(h.returnType)) {
    return emitPagedRunHandler(api.name, route, h, ctx);
  }
  const method = route.method.toLowerCase();
  // Classify each handler param: a path-bound id/scalar (name in a `{token}`),
  // a `command`/`query` request RECORD (`cmd`/`query` — the body/query-string
  // deserialises into the payload's DTO; the body reads `cmd.<field>`), or a
  // legacy scalar body param.  A record's fields bind from the SAME request
  // location an equivalent flat param would (path if the field name is a route
  // token, else the query string on a bodyless method, else the body), so the
  // wire is unchanged.  The location is `routedParamSource`'s — the rule the
  // e2e surface and every other backend read too.
  // Each slot carries its wire name (`routedWireName`): the name its binding
  // gives it, else the field's own.
  // `defaulted`: the record field declares a default the door fills, so the
  // wire may leave the value out.
  type Slot = {
    name: string;
    type: TypeIR;
    source: RoutedParamSource;
    wire: string;
    defaulted: boolean;
  };
  const mayBeAbsent = (slot: Slot): boolean => slot.defaulted && slot.type.kind !== "optional";
  const absentZod = (slot: Slot, zod: string): string =>
    mayBeAbsent(slot) ? `${zod}.optional()` : zod;
  /** The type a query slot is parsed and published as: a defaulted one is not
   *  a required parameter (`requiredParam`). */
  const slotType = (slot: Slot): TypeIR =>
    mayBeAbsent(slot) ? { kind: "optional", inner: slot.type } : slot.type;
  const bodySlots: Slot[] = [];
  const pathSlots: Slot[] = [];
  const querySlots: Slot[] = [];
  // A `send` route's binding block reads a field off a header, the raw body,
  // or a form field or multipart part.
  const headerSlots: Slot[] = [];
  const formSlots: Slot[] = [];
  let rawBodySlot: Slot | undefined;
  const formBody = routeFormBody(route);
  const addSlot = (name: string, type: TypeIR, defaulted = false): void => {
    const source = routedParamSource(name, route, false);
    const slot = { name, type, source, wire: routedWireName(name, route) ?? name, defaulted };
    if (source === "raw-body") rawBodySlot = slot;
    else if (source === "header") headerSlots.push(slot);
    else if (source === "form" || source === "part") formSlots.push(slot);
    else (source === "path" ? pathSlots : source === "query" ? querySlots : bodySlots).push(slot);
  };
  /** The header a header slot reads, lower-cased as hono's validator keys it. */
  const headerKey = (slot: Slot): string => slot.wire.toLowerCase();
  // Per-param materialisation: a record param builds an object literal from its
  // field slots; every other param binds one wire-coerced local.
  type Materialised =
    | { kind: "scalar"; name: string }
    | {
        kind: "record";
        name: string;
        fields: { field: string; type: TypeIR; patched?: boolean; default?: ExprIR }[];
        /** Filling a server-sourced default reads the principal. */
        readsPrincipal: boolean;
      };
  const materialised: Materialised[] = [];
  // The derived request this route carries (`routedRequestSlot`): the route
  // names the derived router's component instead of spelling an anonymous
  // schema, so the two answer alike, and a merge patch (RS-47) leaves an absent
  // field `undefined` for the handler to fill from the stored row.
  const request = routedRequestSlot(ctx, route, h);
  let namedBody: string | undefined;
  if (request) {
    const { slot } = request;
    namedBody = requestComponentNamer(ctx)(
      slot.kind === "create"
        ? { kind: "create", aggregate: slot.aggregate.name }
        : { kind: "operation", aggregate: slot.aggregate.name, operation: slot.operation!.name },
    );
    requestImports.set(namedBody, `${routesModule(slot.aggregate.name)}`);
  }
  const patchedTypes = handlerPatchedTypes(ctx, h);
  for (const p of h.params) {
    const rec = requestRecordFor(p.type, ctx);
    if (rec) {
      const typeOfField = (f: { name: string; type: TypeIR }): TypeIR =>
        patchedTypes.get(f.name) ?? f.type;
      // The derived request's own schema applies its constant defaults
      // (`.default(…)`), so there the door fills only the server-sourced ones.
      const serverSourced = new Set(serverDefaultedFields(rec.fields).map((f) => f.name));
      const atDoor = (name: string): boolean =>
        serverSourced.has(name) ||
        namedBody === undefined ||
        routedParamSource(name, route, false) !== "body";
      const doorDefaults = new Map(
        rec.fields.flatMap((f) => (f.default && atDoor(f.name) ? [[f.name, f.default]] : [])),
      );
      for (const f of rec.fields) addSlot(f.name, typeOfField(f), doorDefaults.has(f.name));
      materialised.push({
        kind: "record",
        name: p.name,
        fields: rec.fields.map((f) => ({
          field: f.name,
          type: typeOfField(f),
          // A field the handler applies as a merge patch may be absent: the
          // record type says so whichever route (or the bus) builds it.
          patched: patchedTypes.has(f.name),
          default: doorDefaults.get(f.name),
        })),
        readsPrincipal: serverDefaultsReadPrincipal(rec.fields),
      });
    } else {
      addSlot(p.name, p.type);
      materialised.push({ kind: "scalar", name: p.name });
    }
  }
  // An extern handler returns iff it declares a returnType (there's no lowered
  // returnValue — the body is bodyless); a DSL-bodied handler returns iff its
  // body ends in a `return` (`returnValue`).
  const hasReturn = h.extern ? !!h.returnType : !!h.returnValue;
  // The route's success status and body shape (a declared `httpStatus
  // <Record> -> 201`; a result of type `X id` is the object `{ id }`).
  const success = routeSuccess(api, route, h);
  const plan = routeReplyPlan(route, h, ctx);
  // A redirect's Location is checked against the deployable's own origin and
  // its `origins:` before it is sent.
  const redirects = success.status >= 300 && success.status < 400;
  const reply =
    plan && replySpecLiteral(plan, redirects ? (hatchHost?.deployable.origins ?? []) : undefined);
  /** The route's exit for a serialized value. */
  const exit = (value: string, trace = false): string[] =>
    reply
      ? [`    return replyWith(__c, ${value}, ${success.status}, ${reply}) as never;`]
      : answerLines(value, success.status, trace);
  /** The exit of a value no serializer made, spelled as its schema's type. */
  const rawExit = (value: string, type: string): string =>
    reply
      ? `    return replyWith(__c, ${value} as never, ${success.status}, ${reply}) as never;`
      : `    return __c.json(${value} as ${type}, ${success.status});`;
  // The aggregate a DSL-bodied handler answers; undefined for extern or a
  // non-entity return.
  const ret = h.extern ? undefined : returnEntity(h, ctx);
  // A SINGLE aggregate/entity return types its 200, which hono checks the
  // serialized answer against.
  const typedResponseName = hasReturn && ret && !ret.isCollection ? ret.respName : undefined;
  // The cached by-id read this route answers (`cachedHandlerRead`).
  const cached =
    // A cached answer would skip the count.
    cacheHost && !h.extern && entryLimits(h, ctx).length === 0
      ? cachedHandlerRead(cacheHost.sys, ctx, h, cacheHost.deployable)
      : undefined;
  // A scalar or declared-record answer declares its own wire schema, so the served 200 reads as the reference contract's does.
  const scalar = declaredAnswer(h, ctx);
  /** The schema that says what the answer holds; a loose one says nothing. */
  const named = typedResponseName ?? scalar?.schema;
  /** The 200 schema, as its answer is typed. */
  const answeredAs = (schema: string): string =>
    h.extern || !hasReturn || answersRaw(h) ? schema : answerSchema(schema, h.returnType, ctx);
  // A collection answer keeps a loose body but declares the array, so the
  // served document reads as the reference contract's list does.
  const answersList =
    hasReturn && !h.extern && h.returnType
      ? (() => {
          const norm = normalizeHandlerReturn(h.returnType, ctx);
          return !!norm && norm.kind !== "union" && wireTypeInfo(norm, "response").isCollection;
        })()
      : false;
  // A workflow instance read answers its instance rows: the 200 names the
  // `<Wf>InstanceResponse` the derived instance routes declare.
  const instanceRead = returnedInstanceRead(h);
  const instanceResp = instanceRead
    ? ref(tsNamed(NODE_MODULES.workflows, SCHEMA_NAMES.instanceResponse(instanceRead.workflowName)))
    : undefined;
  const instanceSchema =
    instanceResp && (instanceRead!.read.op === "all" ? `z.array(${instanceResp})` : instanceResp);
  const looseList = `z.array(z.unknown())${h.returnType?.kind === "optional" ? ".nullable()" : ""}`;
  const looseBodySchema = instanceSchema ?? (answersList ? looseList : "z.unknown()");
  // The answer's static type must fit the declared schema: an array schema
  // takes `unknown[]`, not `unknown`.
  const looseCast = instanceResp
    ? `unknown as z.infer<typeof ${instanceResp}>${instanceRead!.read.op === "all" ? "[]" : ""}`
    : answersList
      ? "unknown[]"
      : "unknown";
  let out: string[] = [];
  out.push(`app.openapi(`);
  out.push(`  createRoute({`);
  out.push(`    method: "${method}",`);
  out.push(`    path: "${route.path}",`);
  out.push(`    tags: ["${api.name}"],`);
  // The bare lower-first handler name — the operationId .NET (action name),
  // python (`operation_id=`) and java (method name) publish for the same route,
  // which the 5-way OpenAPI parity gate compares exactly.
  out.push(`    operationId: "${camelId(opHandler(h.name))}",`);
  const routeRole = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command";
  out.push(
    ...commandMiddlewareLines(
      ctx,
      handlerEntryKey(h, ctx),
      "    ",
      bodyIsolation(handlerScope(h, routeRole), ctx, tenancyHost).level,
    ),
  );
  const reqParts: string[] = [];
  if (pathSlots.length > 0) {
    reqParts.push(
      `params: z.object({ ${pathSlots.map((s) => `${wireKey(s.wire)}: ${pathParamZod(s.type, ctx)}`).join(", ")} })`,
    );
  }
  if (querySlots.length > 0) {
    reqParts.push(
      `query: z.object({ ${querySlots.map((s) => `${wireKey(s.wire)}: ${pathParamZod(slotType(s), ctx)}`).join(", ")} })`,
    );
  }
  if (headerSlots.length > 0) {
    reqParts.push(
      `headers: z.object({ ${headerSlots.map((s) => `${JSON.stringify(headerKey(s))}: ${absentZod(s, `z.string()${s.type.kind === "optional" ? ".optional()" : ""}`)}`).join(", ")} })`,
    );
  }
  if (formBody) {
    // A form field is text, parsed as a query value is; a `bytes` part is a
    // file, a `string` part its text.
    const media =
      formBody === "multipart" ? "multipart/form-data" : "application/x-www-form-urlencoded";
    const fieldZod = (s: Slot): string =>
      s.source === "part" && bytesType(s.type.kind === "optional" ? s.type.inner : s.type)
        ? `z.custom<File>((v) => v instanceof File).openapi({ type: "string", format: "binary" })${s.type.kind === "optional" ? ".optional()" : ""}`
        : pathParamZod(s.type, ctx);
    reqParts.push(
      `body: { content: { "${media}": { schema: z.object({ ${formSlots.map((s) => `${wireKey(s.wire)}: ${absentZod(s, fieldZod(s))}`).join(", ")} }) } }, required: true }`,
    );
  }
  if (rawBodySlot) {
    reqParts.push(
      `body: { content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } }, required: true }`,
    );
  }
  if (bodySlots.length > 0) {
    // A field the handler passes on to a `patch(…)` update may be left out.
    const slotZod = (s: Slot): string =>
      patchedTypes.has(s.name) && s.type.kind !== "optional"
        ? `${bodyZod(s.type, ctx)}.optional()`
        : absentZod(s, bodyZod(s.type, ctx));
    const inline = `z.object({ ${bodySlots.map((s) => `${s.name}: ${slotZod(s)}`).join(", ")} })`;
    reqParts.push(`body: { content: { "application/json": { schema: ${namedBody ?? inline} } } }`);
  }
  // A parameterless command that takes over the derived create slot answers
  // that route's media-type contract: an optional JSON body, and a foreign
  // Content-Type refused with the declared 415.  Any other parameterless command
  // reads no body and accepts any request.
  const bodylessCommand = !h.extern && bodySlots.length === 0 && claimsDerivedCreate(route, ctx);
  if (bodylessCommand) {
    reqParts.push(
      `body: { content: { "application/json": { schema: z.object({}) } }, required: false }`,
    );
  }
  if (reqParts.length > 0) {
    out.push(`    request: { ${reqParts.join(", ")} },`);
  }
  // An expected-failure result (`T or E`): the success status declares the success arms and
  // each error arm's status its problem body, as on an operation route.
  const er = entryResult(h);
  const split =
    er && h.returnType?.kind === "union" ? opUnionResponses(h.returnType.variants, ctx) : null;
  const responsesAt = out.length;
  out.push(`    responses: {`);
  if (plan) {
    out.push(`      ${success.status}: ${replyResponseZod(plan, success.status, ctx)},`);
  } else if (split) {
    out.push(
      `      ${success.status}: { description: ${JSON.stringify(successPhrase(success.status))}, content: { "application/json": { schema: ${answeredAs(split.successName)} } } },`,
    );
  } else if (success.body === "id-object") {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "OK"}", content: { "application/json": { schema: Create${success.idOf}Response } } },`,
    );
  } else if (success.body === "value") {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "OK"}", content: { "application/json": { schema: ${named ? answeredAs(named) : looseBodySchema} } } },`,
    );
  } else {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "No content"}" },`,
    );
  }
  for (const st of split?.errorStatuses ?? []) {
    out.push(
      `      ${st.status}: { description: ${JSON.stringify(reasonPhrase(st.status))}, content: { "application/problem+json": { schema: z.union([${T.ProblemDetails}, ${st.arms.map((a) => a.problemName).join(", ")}]) } } },`,
    );
  }
  out.push(...routedProblemResponseLines(route, h, ctx));
  out.push(`    },`);
  if (split) {
    // A status an error arm answers is declared once, with the arm's problem body.
    const armStatuses = new Set(split.errorStatuses.map((st) => `${st.status}:`));
    const seen = new Set<string>();
    const resp = out.splice(responsesAt);
    const declared = resp.slice(1, -1).filter((l) => {
      const key = l.trim().split(" ")[0]!;
      if (!armStatuses.has(key)) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // Ascending by status, as every other route declares them.
    declared.sort((a, b) => Number(a.trim().split(":")[0]) - Number(b.trim().split(":")[0]));
    out.push(resp[0]!, ...declared, resp[resp.length - 1]!);
  }
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  // A port effect is keyed under the request's Idempotency-Key, else this
  // execution (`PORT_EFFECT_KEY_BASES`).  A hand-written body's calls are not
  // known, so a body whose `ctx` carries ports is keyed whenever it runs.
  const keyed = h.extern
    ? (handlerHatch(h, ctx, hatchHost)?.ctx.ports.length ?? 0) > 0
    : bodyPorts(h.statements, [h.returnValue]).some((p) => p.kind === "effect");
  if (keyed)
    out.push(
      `    ${T.beginPortKeys}(${requestKeyBase("__c", commandHandlerKey(ctx.name, h.name))});`,
    );
  if (pathSlots.length > 0) out.push(`    const params = __c.req.valid("param");`);
  if (formBody) out.push(`    const __form = __c.req.valid("form");`);
  if (querySlots.length > 0) out.push(`    const __query = __c.req.valid("query");`);
  if (headerSlots.length > 0) out.push(`    const __headers = __c.req.valid("header");`);
  if (rawBodySlot)
    out.push(
      `    const __rawBody = await readRawBody(__c, ${bytesType(rawBodySlot.type)?.max ?? 0});`,
    );
  if (bodySlots.length > 0) {
    // A foreign Content-Type SKIPS hono's zod body validator (schemathesis F1).
    out.push(`    requireJsonContentType(__c);`);
    out.push(`    const __body = __c.req.valid("json");`);
    if (emitTrace) {
      // Keys only: a dev trace stream must not carry request values.
      out.push(
        `    ${renderHonoLogCall("wireIn", "keys: Object.keys(__body as Record<string, unknown>)", "__c")}`,
      );
    }
  } else if (bodylessCommand) {
    out.push(`    requireJsonContentType(__c);`);
  }
  // Bind each handler param to a local (path/body scalar → one wire-coerced
  // local; record → an object literal of wire-coerced fields), so every param
  // `ref` / `cmd.<field>` in the body renders against a local in scope.
  const paramExprs = new Map<string, string>();
  const slotOf = new Map(
    [
      ...pathSlots,
      ...querySlots,
      ...bodySlots,
      ...headerSlots,
      ...formSlots,
      ...(rawBodySlot ? [rawBodySlot] : []),
    ].map((sl) => [sl.name, sl]),
  );
  const wireSrc = (name: string): string => {
    const slot = slotOf.get(name)!;
    const at = IDENT.test(slot.wire) ? `.${slot.wire}` : `[${JSON.stringify(slot.wire)}]`;
    switch (slot.source) {
      case "raw-body":
        return "__rawBody";
      case "header":
        return `__headers[${JSON.stringify(headerKey(slot))}]`;
      case "path":
        return `params${at}`;
      case "query":
        return `__query${at}`;
      case "form":
      case "part":
        return `__form${at}`;
      default:
        return `__body.${name}`;
    }
  };
  // The raw body is already the field's bytes and a `bytes` part is read
  // from its file, up to the field's maximum; every other value is decoded
  // from its wire form.
  const toDomain = (name: string, type: TypeIR): string => {
    const slot = slotOf.get(name)!;
    if (slot.source === "raw-body") return wireSrc(name);
    const bytes = bytesType(type.kind === "optional" ? type.inner : type);
    if (slot.source === "part" && bytes)
      return type.kind === "optional"
        ? `(${wireSrc(name)} == null ? null : await readPart(${wireSrc(name)}, ${bytes.max}))`
        : `await readPart(${wireSrc(name)}, ${bytes.max})`;
    return wireToDomainExpr(wireSrc(name), type, ctx, true);
  };
  // A server-sourced default (`now()` / `currentUser.*`) is filled HERE, where
  // the record is built: the request door, as on the derived create route.  A
  // `currentUser.*` default reads the principal, so it is bound first.
  const principalAtDoor = materialised.some((m) => m.kind === "record" && m.readsPrincipal);
  if (principalAtDoor) out.push(CURRENT_USER_BIND);
  for (const m of materialised) {
    if (m.kind === "scalar") {
      const p = h.params.find((pp) => pp.name === m.name)!;
      out.push(`    const ${DOMAIN_NAMES.ts.binding(m.name)} = ${toDomain(m.name, p.type)};`);
    } else {
      // A merge-patch field the body leaves out stays `undefined`: the
      // handler reads that as "keep the stored value".
      const fields = m.fields
        .map((f) => {
          const value = toDomain(f.field, f.type);
          if (f.patched) {
            return `${DOMAIN_NAMES.ts.field(f.field)}: ${wireSrc(f.field)} === undefined ? undefined : ${value}`;
          }
          if (f.default && slotOf.get(f.field)!.source !== "path") {
            return `${DOMAIN_NAMES.ts.field(f.field)}: ${serverDefaultCoalesce(wireSrc(f.field), value, f.default)}`;
          }
          return `${DOMAIN_NAMES.ts.field(f.field)}: ${value}`;
        })
        .join(", ");
      out.push(`    const ${DOMAIN_NAMES.ts.binding(m.name)} = { ${fields} };`);
    }
    paramExprs.set(m.name, DOMAIN_NAMES.ts.binding(m.name));
  }
  // A body that reads `currentUser` (a `requires` gate — `getHandler` splices
  // the aggregate's read gate in — or an expression) needs it bound, exactly as
  // the workflow and aggregate routes bind it.
  if (
    !start &&
    hostPrincipal &&
    (handlerNeedsCurrentUser(h, ctx) ||
      (!h.extern && bodyCreatesNeedCurrentUser(h.statements, ctx)) ||
      sendsNeedUser(h.statements, records)) &&
    !principalAtDoor
  )
    out.push(CURRENT_USER_BIND);
  // A workflow start: the route builds the record and starts the workflow
  // through its `dispatch<Record>`, which answers the create's result (or an
  // error variant, rolled back) for the route to answer.
  if (start) {
    const record = start.whole
      ? DOMAIN_NAMES.ts.binding(h.params[0]!.name)
      : `{ ${h.params.map((p) => `${p.name}: ${DOMAIN_NAMES.ts.binding(p.name)}`).join(", ")} }`;
    if (start.dispatch.usesUser && !principalAtDoor) out.push(CURRENT_USER_BIND);
    const fn = ref(tsNamed(start.dispatch.module, start.dispatch.fn));
    const call = `${fn}(db, events, ${record}${start.dispatch.usesUser ? ", currentUser" : ""}${start.dispatch.counted ? ", true" : ""})`;
    if (er) {
      out.push(
        `    const handlerResult = (await ${call}) as { type: string } & Record<string, unknown>;`,
        ...entryErrorAnswer(er, ctx, "    ", "handlerResult"),
        ...entrySuccessAnswer(h, ctx, success.status),
      );
    } else if (hasReturn) {
      out.push(`    const __result = await ${call};`);
      out.push(
        success.body === "id-object"
          ? `    return __c.json({ id: __result as string }, ${success.status});`
          : rawExit("__result", scalar?.ts ?? looseCast),
      );
    } else {
      out.push(`    await ${call};`);
      out.push(answerEmptyLine(success.status));
    }
    out.push(`  },`);
    out.push(`);`);
    return out;
  }
  // Extern handler: no DSL body — no workflow statements.  The generated
  // wrapper (`handlerHatch`: gates, unit of work, call, commit, events) runs
  // the scaffold-once user impl as `(request, ctx)`.  An aggregate in the
  // result goes out through its repository's wire projection
  // (`externProjection`); anything else serialises as the impl returned it.
  // The one catcher of a declared record is that record's `dispatch<Record>`
  // entry, and the route calls it.
  if (h.extern) {
    const hatch = handlerHatch(h, ctx, hatchHost)!;
    const only = materialised.length === 1 ? materialised[0] : undefined;
    const record = only?.kind === "record" ? h.params[0]!.type : undefined;
    const dispatched =
      hatch.record !== undefined && only?.kind === "record" && record?.kind === "entity";
    const declaredErrors = hatchDeclaredErrors(hatch);
    const contractType = (name: string): string =>
      refType(tsNamed(contextModules(ctx.name).handlerContract(handlerKebab(h.name)), name));
    const wrapper = renderHatchWrapper(hatch, ctx, {
      implFn: externImplRef(ctx.name, h.name),
      ctxType: contractType(hatchCtxName(h)),
      requestType: contractType(hatchRequestName(h)),
      paramExprs,
      hasReturn,
      usingMikro,
      success: { status: success.status, idObject: success.body === "id-object" },
      errorAnswer: dispatched ? "dispatch" : "route",
      successAnswer: (v) => entrySuccessAnswer(h, ctx, success.status, v),
      project: externProjection(h, ctx),
      ...(h.rateLimit ? { count: takeLine(h.rateLimit, ctx, paramExprs, "    ", dispatched) } : {}),
    });
    if (dispatched && only?.kind === "record" && record?.kind === "entity") {
      dispatchSink.push(dispatchFunction(ctx.name, record.name, only, wrapper, usingMikro));
      const usesUser = wrapper.some((l) => /\bcurrentUser\b/.test(l));
      const userArg = usesUser
        ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
        : "";
      const call = `${dispatchName(record.name)}(db, events, ${DOMAIN_NAMES.ts.binding(only.name)}${userArg}${entryArg(h, ctx)})`;
      if (declaredErrors.length > 0) {
        // The entry rolled a declared error back and returned it; the route
        // answers it, as it answers a success.
        out.push(
          `    const __result = (await ${call}) as { type: string } & Record<string, unknown>;`,
        );
        out.push(...entryErrorAnswer(failureArms(declaredErrors), ctx, "    ", "__result"));
        out.push(...entrySuccessAnswer(h, ctx, success.status, "__result"));
      } else if (hasReturn) {
        out.push(`    const __result = await ${call};`);
        out.push(
          success.body === "id-object"
            ? `    return __c.json({ id: __result as string }, ${success.status});`
            : rawExit("__result", scalar?.ts ?? looseCast),
        );
      } else {
        out.push(`    await ${call};`);
        out.push(answerEmptyLine(success.status));
      }
    } else {
      if (hatch.ctx.principal && !principalAtDoor) out.push(CURRENT_USER_BIND);
      out.push(...wrapper);
    }
    out.push(`  },`);
    out.push(`);`);
    return out;
  }
  // Repos constructed inline on the request `db` (matches aggregate/workflow
  // routes).  `getById` throws AggregateNotFoundError → 404 via onError, so a
  // load needs no explicit guard.
  // A handler orchestrates `reading`-tier domain services exactly as a workflow
  // does, so it constructs the read-repo repositories those services take even
  // when its own body never reads them directly, and renders its `return` with
  // the same port resolver.
  // The route's optimistic-concurrency answer (`routeConcurrency`): the client's
  // `If-Match` is read into `__cc` and compared with the loaded row's version
  // right after its load; a read hands the loaded version back through `__cc`
  // for the `ETag` header.  A dispatched body takes `__cc` as a parameter.
  const cc = handlerConcurrency(ctx, h);
  const routeCc = routeConcurrency(route, ctx, h);
  const onlyParam = materialised.length === 1 ? materialised[0] : undefined;
  const dispatchesRecord =
    onlyParam?.kind === "record" &&
    h.params[0]!.type.kind === "entity" &&
    dispatchedRecord(ctx, h.name);
  if (routeCc || (cc && !dispatchesRecord)) {
    const ifMatch = routeCc?.readsIfMatch ? `{ ifMatch: __c.req.header("if-match") }` : "{}";
    out.push(`    const __cc: ${CONCURRENCY_CARRIER_TS} = ${ifMatch};`);
  }
  const bodyStart = out.length;
  const repos = mergeHandlerReadRepoRepos(
    collectReposForWorkflow(h),
    h.statements,
    hasReturn && h.returnValue ? [h.returnValue] : [],
    ctx,
  );
  const handleOf = repoHandles([h.statements], h.params);
  if (er) {
    const onlyParam = materialised.length === 1 ? materialised[0] : undefined;
    const recordParam = onlyParam?.kind === "record" ? h.params[0]!.type : undefined;
    if (
      onlyParam?.kind === "record" &&
      recordParam?.kind === "entity" &&
      dispatchedRecord(ctx, h.name)
    ) {
      // The dispatch runs the body and answers the tagged result; the route
      // answers each error arm and the success body.
      const body = entryHandlerBody(
        h,
        er,
        ctx,
        paramExprs,
        repos,
        usingMikro,
        "dispatch",
        cc,
        hostPrincipal,
        tenancyHost,
        !!routeCc?.sendsETag,
        records,
      );
      dispatchSink.push(dispatchFunction(ctx.name, recordParam.name, onlyParam, body, usingMikro));
      const usesUser = body.some((l) => /\bcurrentUser\b|__maskUser/.test(l));
      const userArg = usesUser
        ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
        : "";
      out.push(
        `    const handlerResult = await ${dispatchName(recordParam.name)}(db, events, ${DOMAIN_NAMES.ts.binding(onlyParam.name)}${userArg}${entryArg(h, ctx)}${routeCc ? ", __cc" : ""});`,
        ...refusalAnswers(er, ctx, "handlerResult"),
        ...(routeCc?.sendsETag ? [ROW_ETAG_LINE] : []),
        ...exit("handlerResult"),
      );
    } else {
      out.push(
        ...entryHandlerBody(
          h,
          er,
          ctx,
          paramExprs,
          repos,
          usingMikro,
          "route",
          cc,
          hostPrincipal,
          tenancyHost,
          !!routeCc?.sendsETag,
          records,
        ),
        ...refusalAnswers(er, ctx, "handlerResult"),
        ...(routeCc?.sendsETag ? [ROW_ETAG_LINE] : []),
        ...exit("handlerResult"),
      );
    }
    out.push(`  },`);
    out.push(`);`);
    return out;
  }
  // A command handler runs in one transaction (`bodyIsolation`),
  // aggregate events buffered until it commits, so a failure part-way through
  // — a row outside the write scope, a later row's precondition — rolls back
  // the rows it already changed.  The body renders into `out` at the plain
  // indent and is re-indented into the transaction callback below.
  const writeScope = writeScopeContext(h.statements, ctx);
  const role = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command";
  // A command handler runs in one transaction, so its history rows commit with
  // the change they record.
  const isolation = bodyIsolation(handlerScope(h, role), ctx, tenancyHost);
  const inTx = isolation.holdsTransaction;
  const counted = countedEntry(
    h,
    ctx,
    paramExprs,
    routeCrossOrg,
    hostPrincipal,
    !!dispatchesRecord,
  );
  const head = out;
  head.push(...counted.lines);
  out = [];
  const [handle, dispatcher] = inTx ? ["tx", "__deferred"] : ["db", "events"];
  // An `emit` collects onto `workflowEvents`, dispatched once the body (and,
  // in a transaction, its commit) has succeeded — the workflow route's sink.
  const hasEmit = workflowEmits(h.statements).length > 0;
  if (hasEmit) head.push(`    const workflowEvents: Events.DomainEvent[] = [];`);
  const dispatchEmits = hasEmit ? [dispatchWorkflowEvents("    ", routeCrossOrg.size > 0)] : [];
  for (const r of repos) {
    out.push(
      `    const ${handleOf(r.repoName)} = ${openRepository(`${r.aggName}Repository`, handle, dispatcher)};`,
    );
  }
  // Load → mutate → save body, rendered through the shared Hono workflow stmt
  // target (handlers carry no `this` state, so the default `thisName` is inert).
  const readScope = readScopeOf(ctx, handleOf);
  const announcer = handlerAnnouncer(ctx, h.statements, h.savesAtExit, {
    handle,
    handleOf,
  });
  const answer = branchAnswer(h.statements, h.returnValue);
  const carried = carriedLetLines(answer, ctx.payloads, "    ");
  out.push(...carried.head);
  // A sent query answered whole goes out as its dispatch serialized it.
  const sent = success.body === "value" ? answeredSend(h)?.result.name : undefined;
  const reads = rowReads(
    announcer.wrap(
      answersReferencedDelete(
        honoWorkflowStmtTarget(
          ctx,
          entryGatePlan(h, ctx, counted),
          paramExprs,
          byIdLoadScope(h, ctx),
          handle,
          "this",
          undefined,
          writeScope,
          undefined,
          bodySends(
            h.statements,
            { handle, events: dispatcher },
            records,
            undefined,
            sent === undefined ? undefined : { name: sent, read: readsLocal(h, sent) },
          ),
          false,
          undefined,
          undefined,
          hostPrincipal,
          routeCrossOrg,
          handleOf,
          undefined,
          answer,
        ),
      ),
    ),
    h,
    ctx,
  );
  const chunks = renderWorkflowStmtChunks(h.statements, reads.target, "    ", h.savesAtExit);
  out.push(...announcer.queues("    "));
  chunks.forEach((chunk, i) => {
    if (i < counted.gates) return;
    out.push(...chunk);
    if (cc && i === cc.loadIndex) {
      out.push(
        ...concurrencyLines(cc, {
          loaded: DOMAIN_NAMES.ts.binding(cc.loadedVar),
          id: renderExprWithParams(cc.idArg, paramExprs, "this", readScope),
          viaDispatch: !!dispatchesRecord,
          sendsETag: !!routeCc,
          pad: "    ",
        }),
      );
    }
  });
  out.push(...announcer.exitSaves(savesOwedAtExit(h.statements, h.savesAtExit), "    "));
  out.push(...carried.tail);
  const idObject = success.body === "id-object";
  const raw = answersRaw(h);
  const type = hasReturn ? h.returnType : undefined;
  const cachedId = cached && !idObject ? cachedIdExpr(cached) : undefined;
  const cachedType = ret && `ReturnType<typeof ${aggregateWireRef(ret.agg)}>`;
  const logsAnswer = emitTrace && answersObject(h, success.body);
  /** The lines that answer the serialized value held in `value`. */
  const exits = (value: string): string[] =>
    raw
      ? [rawExit(value, scalar?.ts ?? looseCast)]
      : exit(idObject ? answeredId(value) : value, logsAnswer);
  /** A cached read's lines: a hit answers ahead of the body. */
  const hit = (): string[] =>
    cached && cachedId && cachedType
      ? renderCacheHit(
          cached.read,
          cachedId,
          cachedType,
          "    ",
          "__c",
          (wire) => `${ref(tsNamed(NODE_MODULES.wire, "answer"))}(__c, ${wire}, 200)`,
        )
      : [];
  const store = (value: string, etag: string): string[] =>
    cached && cachedId ? renderCacheStore(cached.read, cachedId, value, etag, "    ", "__c") : [];
  // The body's value, serialized: what a transaction hands back, a dispatch
  // entry returns and a route answers.
  let value: string | undefined;
  if (type) {
    const v = h.returnValue!;
    const retExpr =
      v.kind === "ref" && reads.answered(v.name) !== v.name
        ? DOMAIN_NAMES.ts.binding(reads.answered(v.name))
        : renderExprWithParams(v, paramExprs, "this", readScope);
    out.push(
      ...maskBind(
        !raw && sent === undefined && answersMasked(type, ctx),
        dispatchesRecord ? "dispatch" : "route",
      ),
    );
    // A `T?` entity return answers its miss as the find-absence 404: bind the
    // value once, refuse null, serialize the binding.
    const absentIs404 = !!ret && routedAbsenceAnswers404(h, ctx);
    if (absentIs404) {
      out.push(`    const __found = ${retExpr};`);
      out.push(
        `    if (__found == null) throw new ${T.AggregateNotFoundError}(${JSON.stringify(FIND_ABSENT_DETAIL)});`,
      );
    }
    if (sent !== undefined) value = sentLocal(DOMAIN_NAMES.ts.binding(sent));
    else if (raw || idObject) value = retExpr;
    else {
      const spelled = absentIs404
        ? answered(peelNullable(type), "__found", ctx)
        : answered(type, retExpr, ctx);
      out.push(...spelled.pre.map((l) => `    ${l}`));
      value = spelled.value;
    }
  }
  if (inTx) {
    if (value !== undefined) out.push(`    return ${value};`);
    head.push(`    const __deferred = deferredDispatcher(events);`);
    head.push(
      `    ${value === undefined ? "" : "const __response = "}await ${txWrapperCall(usingMikro)}`,
    );
    for (const l of out) head.push(l === "" ? l : `  ${l}`);
    head.push(`    }${transactionOpts(isolation.level, usingMikro)});`);
    head.push(`    await __deferred.flush();`);
    if (value !== undefined) value = "__response";
  } else {
    head.push(...out);
  }
  head.push(...dispatchEmits);
  const record = onlyParam?.kind === "record" ? h.params[0]!.type : undefined;
  if (onlyParam?.kind === "record" && record?.kind === "entity" && dispatchesRecord) {
    // The handler is the one catcher of its record, so its body becomes the
    // record's dispatch entry, which the route calls.
    if (value !== undefined) head.push(`    return ${value};`);
    const body = head.splice(bodyStart);
    dispatchSink.push(dispatchFunction(ctx.name, record.name, onlyParam, body, usingMikro));
    const usesUser = body.some((l) => /\bcurrentUser\b/.test(l));
    const userArg = usesUser
      ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
      : "";
    const call = `${dispatchName(record.name)}(db, events, ${DOMAIN_NAMES.ts.binding(onlyParam.name)}${userArg}${entryArg(h, ctx)}${routeCc ? ", __cc" : ""})`;
    if (value === undefined) {
      head.push(`    await ${call};`, answerEmptyLine(success.status));
    } else {
      const etag = `versionETag(__cc.${ROW_VERSION_FIELD}!)`;
      head.push(...hit(), `    const __result = await ${call};`);
      if (routeCc?.sendsETag) head.push(`    __c.header("etag", ${etag});`);
      head.push(...store("__result", routeCc?.sendsETag ? etag : "null"), ...exits("__result"));
    }
  } else if (value === undefined) {
    head.push(answerEmptyLine(success.status));
  } else if (cached && cachedId) {
    head.splice(bodyStart, 0, ...hit());
    const etag =
      routeCc?.sendsETag && cc
        ? `versionETag(${DOMAIN_NAMES.ts.binding(cc.loadedVar)}.${cc.versionField})`
        : "null";
    head.push(`    const __out = ${value};`, ...store("__out", etag), ...exits("__out"));
  } else {
    head.push(...exits(value));
  }
  head.push(`  },`);
  head.push(`);`);
  return head;
}

/** `dispatch<Record>` — the one generated entry a request record is
 *  dispatched through: the handler's body (its repositories, transaction,
 *  saves, events and result) with the HTTP edge left to the caller.  The
 *  route binds the record and answers the result; a later caller (the
 *  command bus, a workflow `send`) calls the same function. */
/** The tagged value an expected-failure handler's dispatch answers. */
/** A route's `ETag` from the version its body carried out in `__cc`. */
const ROW_ETAG_LINE = `    __c.header("etag", versionETag(__cc.${ROW_VERSION_FIELD}!));`;
