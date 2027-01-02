// The `serve(app, createRoute(…))` registration of one routed handler.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { camelId, DOMAIN_NAMES, opHandler } from "../../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import { HISTORY_PAGE_SCHEMA } from "../../../../generator/typescript/emit/audit-history.js";
import { historyPageReaderRef } from "../../../../generator/typescript/emit/history-query.js";
import {
  EVENT_STREAM_METHOD,
  recordsEvents,
} from "../../../../generator/typescript/event-stream-read.js";
import { NODE_MODULES } from "../../../../generator/typescript/layout.js";
import { openOnWork, repositoryRef } from "../../../../generator/typescript/open-repository.js";
import {
  answerHeld,
  recordedAnswer,
  recordsRow,
  servedArg,
} from "../../../../generator/typescript/read-record.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { tsNotFoundThrow } from "../../../../generator/typescript/wire-policy-ts.js";
import { dispatchedRecord } from "../../../../ir/plan/command-bus.js";
import { type EntrySurface, requiresSignIn } from "../../../../ir/plan/entry-surface.js";
import { wireAsksCaller } from "../../../../ir/plan/file-links.js";
import { bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import type { HatchHost } from "../../../../ir/plan/handler-hatch.js";
import { byIdLoadScope } from "../../../../ir/plan/index.js";
import { linkOnlyRoutes } from "../../../../ir/plan/link-tenant.js";
import { callsOutside, outsideEffects } from "../../../../ir/plan/outside-effects.js";
import { pageMethodName } from "../../../../ir/plan/query-method.js";
import { entryLimits } from "../../../../ir/plan/rate-limit.js";
import { readOnlyInputFields } from "../../../../ir/plan/read-only-input.js";
import { readCall } from "../../../../ir/plan/read-signature.js";
import { tenantSourceOf } from "../../../../ir/plan/tenant-source.js";
import { commitsApart } from "../../../../ir/plan/workflow-sends.js";
import { pagedReturn } from "../../../../ir/stdlib/generics.js";
import type {
  ApiIR,
  EnrichedBoundedContextIR,
  FindIR,
  RouteIR,
} from "../../../../ir/types/loom-ir.js";
import { tenantContextPlan } from "../../../../ir/util/current-tenant.js";
import { bodyCreatesNeedCurrentUser } from "../../../../ir/util/op-gates.js";
import {
  pagedRowRead,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGates,
  pagedRunSortColumns,
  pagedRunSortDefault,
  requirePagedRunStmt,
  returnedListRead,
} from "../../../../ir/util/paged-run.js";
import { type RoutedParamSource, routedParamBindings } from "../../../../ir/util/routed-handler.js";
import { LINK_TENANT_PARAM } from "../../../../util/principal.js";
import { blankTsLiterals } from "../../../../util/ts-scan.js";
import { gateActs } from "../body-acts.js";
import { WORK } from "../body-frame.js";
import { commandMiddlewareLines } from "../command-entry.js";
import { answerAsksCaller, answeredPage, answerLines, answerSchema } from "../handler-answer.js";
import { pagedListCall, pagedListSchema } from "../paged-list-route.js";
import { requiredParam, serverDefaultCoalesce, wireToDomainExpr } from "../routes-builder.js";
import {
  honoWorkflowStmtTarget,
  renderExprWithParams,
  repoHandles,
  takeLine,
} from "../workflow-builder.js";
import type { SentRecord } from "../workflow-send-builder.js";
import { answerZod } from "./answer-schema.js";
import { type DispatchBlock, entryRef, NO_RECORDS, PAGE, pageFunction } from "./dispatch.js";
import { pageControlZod, pagedQueryParse, pathParamZod, sortZod } from "./request.js";
import { maskBind, pagedSchema, routedProblemResponseLines } from "./responses.js";
import { type AnsweredBody, planRouteAnswers } from "./route-answers.js";
import { routeBody, startBody } from "./route-body.js";
import { hatchBody } from "./route-hatch.js";
import { bindRouteRequest, requestLocals, routeRegistration } from "./route-registration.js";
import { type CacheHost, callerLine, type Handler, handlerEntryKey } from "./shared.js";

/** The paged read enrichment synthesized for `run`. */
function pagedRunFind(
  run: ReturnType<typeof requirePagedRunStmt>,
  ctx: EnrichedBoundedContextIR,
): FindIR | undefined {
  return ctx.repositories
    .find((r) => r.aggregateName === run.aggName)
    ?.finds.find((f) => f.name === pagedRunFindName(run));
}

/** Emit the `serve(app, …)` block for a paged-run queryHandler (`queryHandler
 *  H(...): <Agg> paged { let r = Repo.run(<Criterion>(args)); return r }`).  A
 *  paged read is a GET: the handler's own params become QUERY params (path
 *  tokens stay path params) joined by the `page`/`pageSize`/`sort`/`dir`
 *  pagination controls; the body calls the synthesized paged FIND repo method
 *  (`findAllBy<Criterion>`) and returns the envelope with items wire-projected.
 *  The 200 body declares the named `<Carrier>Paged` schema the reference
 *  contract names (imported from the aggregate schemas file that exports it, or
 *  declared in the api file when no derived find does); the body stays the plain
 *  JSON envelope, cast to that schema's inferred type. */
function emitPagedRunHandler(
  apiName: string,
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  contexts: readonly EnrichedBoundedContextIR[],
): { readonly head: string[]; readonly body: string[]; readonly page: DispatchBlock } {
  const method = route.method.toLowerCase();
  // A row read (`let e = X.events(id)`, `let h = X.history(id)`) pages one row's
  // stored records oldest first: the route takes `page` / `pageSize` only.
  const stream = pagedRowRead(h);
  // Otherwise the returned value is a `let`-ref bound to a `Repo.run(<Criterion>)`
  // (synthCriterion) statement — the shape enrich synthesized the paged FIND
  // for.  Locate it to recover the repo/aggregate + the paged find method name
  // (`retrievalName` = `findAllBy<Criterion>`) + the criterion args.
  const list = returnedListRead(h);
  const run = stream || list ? undefined : requirePagedRunStmt(h, ctx.name);
  // Each param's wire slots, from the shared binding: path tokens stay path
  // params; every other slot (a flat param, or a field of a `query` record
  // param) rides the query string beside the pagination controls.
  const bindings = routedParamBindings(route, h, ctx);
  const slots = bindings.flatMap((b) => b.slots);
  const pathParams = slots.filter((s) => s.source === "path");
  const queryParams = slots.filter((s) => s.source !== "path");
  // The read's own `let` is not emitted, so only the parameters are the author's.
  const handleOf = repoHandles([], h.params);
  // The request-wire local is a temporary only where a parameter is itself called
  // `query`.
  const wireVar = h.params.some((p) => p.name === "query") ? "__query" : "query";
  const out: string[] = [];
  out.push(`${T.serve}(app,`);
  out.push(`  createRoute({`);
  out.push(`    method: "${method}",`);
  out.push(`    path: "${route.path}",`);
  out.push(`    tags: ["${apiName}"],`);
  out.push(`    operationId: "${camelId(opHandler(h.name))}",`);
  out.push(...commandMiddlewareLines(contexts, handlerEntryKey(h, ctx), "    "));
  const reqParts: string[] = [];
  if (pathParams.length > 0) {
    reqParts.push(
      `params: z.object({ ${pathParams.map((p) => `${p.name}: ${pathParamZod(p.type, ctx)}`).join(", ")} })`,
    );
  }
  const queryFields = [
    ...queryParams.map((p) => {
      const parse = pagedQueryParse(p.type, ctx);
      return `${p.name}: ${p.default && p.type.kind !== "optional" ? `${parse}.optional()` : requiredParam(parse, p.type)}`;
    }),
    `page: ${pageControlZod("page")}`,
    `pageSize: ${pageControlZod("pageSize")}`,
    ...(run
      ? [
          `sort: ${sortZod(pagedRunSortColumns(h, ctx))}.default(${JSON.stringify(pagedRunSortDefault(h, ctx))})`,
          `dir: ${pageControlZod("dir")}`,
        ]
      : []),
  ];
  reqParts.push(`query: z.object({ ${queryFields.join(", ")} })`);
  out.push(`    request: { ${reqParts.join(", ")} },`);
  out.push(`    responses: {`);
  const pagedName = pagedSchema(h, ctx)?.schema;
  const historyPage =
    stream?.kind === "history-let"
      ? ref(tsNamed(NODE_MODULES.entityHistory, HISTORY_PAGE_SCHEMA))
      : undefined;
  const answered = (): string => {
    // An event stream's page has its own union, which no module declares.
    if (stream || !h.returnType) return pagedName ?? "z.unknown()";
    return answerSchema(pagedName ?? answerZod(h.returnType, ctx), h.returnType, ctx);
  };
  const schema =
    historyPage ??
    (list && answerSchema(pagedListSchema(list, ctx), h.returnType, ctx)) ??
    answered();
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: ${schema} } } },`,
  );
  out.push(...routedProblemResponseLines(route, h, ctx));
  out.push(`    },`);
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  const head = out.splice(0);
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
      out.push(`    const ${local} = ${fields === "" ? "{}" : `{ ${fields} }`};`);
    } else {
      const s = b.slots[0]!;
      out.push(`    const ${local} = ${wireToDomainExpr(wireRead(s), s.type, ctx)};`);
    }
    paramExprs.set(b.param.name, local);
  }
  const [binding] = bindings;
  const record = dispatchedRecord(ctx, h.name)?.record;
  if (!binding?.record || !record)
    throw new Error(`internal: paged handler '${h.name}' has no record`);
  const requestLines = out.splice(0);
  // The handler's `requires` gates (`pagedHandler(requires:)` splices one) —
  // a 403 before the read, rendered through the shared workflow stmt target.
  const gates = pagedRunGates(h);
  // The expressions the body evaluates itself, ahead of the read or for it.
  const evaluated = [
    ...gates.map((g) => g.expr),
    h.rateLimit?.key,
    ...(run ? pagedRunArgs(run) : []),
    stream?.id,
  ];
  const read = run && pagedRunFind(run, ctx);
  const call = read
    ? readCall(read, {
        declared: (_, i) => renderExprWithParams(pagedRunArgs(run)[i]!, paramExprs, "this"),
        page: (control) => `${PAGE}.${control}`,
        principal: () => "currentUser",
        evaluated,
      })
    : undefined;
  out.push(
    ...renderWorkflowStmtChunks(
      gates,
      honoWorkflowStmtTarget(
        ctx,
        bodyGatePlan(gates, ctx, "request"),
        paramExprs,
        byIdLoadScope({ statements: gates, savesAtExit: [] }, ctx),
        gateActs(ctx, gates),
        "this",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        gateActs(ctx, gates),
      ),
      "    ",
    ).flat(),
    ...(h.rateLimit ? [takeLine(h.rateLimit, ctx, paramExprs, "    ")] : []),
  );
  /** The body as the context's `page<Record>`, and the route that answers its page. */
  const paged = (value: string) => ({
    head,
    body: [
      ...requestLines,
      `    const __result = await ${entryRef(ctx.name, h, record)}(${WORK}, ${DOMAIN_NAMES.ts.binding(binding.param.name)}, ${wireVar});`,
      ...answerLines("__result", 200),
      `  },`,
      `);`,
    ],
    page: pageFunction(
      h,
      ctx,
      record,
      {
        name: binding.param.name,
        fields: binding.slots.map((s) => ({ field: s.name, type: s.type })),
      },
      run ? ["page", "pageSize", "sort", "dir"] : ["page", "pageSize"],
      [...out, `    return ${value};`],
    ),
  });
  if (stream?.kind === "history-let") {
    // The aggregate's history read, a page at a time: the row resolves
    // through the entity read (absent or out of scope → `null` → the getById
    // 404), and actors are resolved as the whole trail's are.
    const agg = ctx.aggregates.find((a) => a.name === stream.aggName);
    if (!agg) throw new Error(`internal: history read over unknown aggregate '${stream.aggName}'`);
    const id = renderExprWithParams(stream.id, paramExprs, "this");
    out.push(
      `    const result = await ${historyPageReaderRef(agg)}(${WORK}, ${id}, ${PAGE}.page, ${PAGE}.pageSize);`,
      `    if (!result) ${tsNotFoundThrow(agg.name, id)}`,
    );
    return paged(
      recordsRow(agg, ctx) ? recordedAnswer(answerHeld("result"), h.name, WORK) : "result",
    );
  }
  if (list) {
    if (list.kind === "instance-let") out.push(...maskBind(answerAsksCaller(h.returnType, ctx)));
    const call = pagedListCall(list, h.returnType, ctx, PAGE, (e) =>
      renderExprWithParams(e, paramExprs, "this"),
    );
    return paged(recordedAnswer(call, h.name, WORK));
  }
  if (stream) {
    // The row resolves through the entity read first (absent or out of scope
    // → `null` → the getById 404), then one page of its stored events.
    const repoVar = handleOf(stream.repoName);
    const id = renderExprWithParams(stream.id, paramExprs, "this");
    out.push(`    const ${repoVar} = ${openOnWork(repositoryRef(stream.aggName), WORK)};`);
    const streamed = ctx.aggregates.find((a) => a.name === stream.aggName);
    const served = streamed && recordsEvents(streamed, ctx) ? servedArg : "";
    const page = `await ${repoVar}.${EVENT_STREAM_METHOD}(${id}, ${PAGE}.page, ${PAGE}.pageSize${served})`;
    out.push(`    const result = ${recordedAnswer(page, h.name, WORK)};`);
    out.push(`    if (!result) ${tsNotFoundThrow(stream.aggName, id)}`);
    return paged("result");
  }
  if (!run || !call) throw new Error(`internal: paged queryHandler '${h.name}' has no read`);
  const repoVar = handleOf(run.repoName);
  out.push(`    const ${repoVar} = ${openOnWork(repositoryRef(run.aggName), WORK)};`);
  out.push(
    `    const result = await ${repoVar}.${pageMethodName(ctx, run.aggName, pagedRunFindName(run))}(${call.args.join(", ")});`,
  );
  const asks = ctx.aggregates.some((a) => a.name === run.aggName && wireAsksCaller(a, ctx));
  out.push(...maskBind(asks));
  return paged(answeredPage(run.aggName, "result", ctx, h.name));
}

/** `body` with the caller and the `work` it names bound ahead of it. */
function framed(
  h: Handler,
  passesOn: boolean,
  body: readonly string[],
  database: string | undefined,
): string[] {
  const lines = [...callerLine(h, passesOn, body, "    "), ...body];
  return [...bindsWork(lines, database), ...lines];
}

/** The request's `work`, for a body that names it: on the database of its context, in
 *  an app with several. */
function bindsWork(body: readonly string[], database: string | undefined): string[] {
  if (!new RegExp(`\\b${WORK}\\b`).test(blankTsLiterals(body.join("\n")))) return [];
  const on = database === undefined ? "" : `.on(${JSON.stringify(database)})`;
  return [`    const ${WORK} = ${T.requestWork}(__c)${on};`];
}

/** One explicit route.  A route with a `reply { … }` block answers through
 *  the kit's reply writers, which lay the result record on the response by the route's
 *  reply plan (`routeReplyPlan`), and declares the plan's success response. */
export function emitRouteHandler(
  api: Pick<ApiIR, "name" | "routeStatuses">,
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  /** Receives the `dispatch<Record>` entry this handler's body becomes. */
  dispatchSink: DispatchBlock[] = [],
  /** The hosting deployable: the hand-written handler's plan reads it to
   *  decide whether the caller is on `ctx`. */
  hatchHost: HatchHost | undefined = undefined,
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
  /** The context's database, on a deployable with several. */
  database?: string,
  /** The deployable's contexts, which a started workflow may send to. */
  contexts: readonly EnrichedBoundedContextIR[] = [ctx],
  /** What the deployable answers, and to whom.  Absent for a dispatch entry. */
  surface?: EntrySurface,
): string[] {
  // Whether the route's caller is resolved: a deployable with no sign-in emits
  // no principal module, so a body there is handed no principal.
  const hostPrincipal =
    hatchHost === undefined || requiresSignIn(hatchHost.deployable, hatchHost.sys);
  const tenancyHost = cacheHost?.sys ?? hatchHost?.sys;
  // paged-run queryHandler: `queryHandler H(...): <Agg> paged { let r =
  // Repo.run(<Criterion>(args)); return r }`.  Handled before the generic path
  // (whose `returnEntity` → `wireTypeInfo` can't render a `paged` generic
  // carrier).  Calls the paged FIND method enrichment synthesizes onto the
  // aggregate's repository: the route exposes page/pageSize/sort/dir
  // + the handler's own params, calls `repo.findAllBy<Criterion>(...)`, and
  // returns the `{items,page,pageSize,total,totalPages}` envelope, each
  // item serialized.
  if (!h.extern && h.returnType && pagedReturn(h.returnType)) {
    const { head, body, page } = emitPagedRunHandler(api.name, route, h, ctx, contexts);
    dispatchSink.push(page);
    return [...head, ...framed(h, true, body, undefined)];
  }
  const request = bindRouteRequest({ route, h, ctx });
  const { materialised } = request;
  const answers = planRouteAnswers({ api, route, h, ctx, hatchHost, cacheHost });
  const locals = requestLocals({
    h,
    ctx,
    request,
    hatchHost,
    emitTrace,
  });
  const { paramExprs } = locals;
  const body: AnsweredBody = start
    ? { lines: startBody({ h, ctx, start, answers }) }
    : h.extern
      ? hatchBody({ h, ctx, hatchHost, materialised, locals, answers })
      : routeBody({
          route,
          h,
          ctx,
          emitTrace,
          hostPrincipal,
          tenancyHost,
          records,
          materialised,
          paramExprs,
          answers,
        });
  if (body.dispatch) dispatchSink.push(body.dispatch);
  const passesOn = !h.extern && bodyCreatesNeedCurrentUser(h.statements, ctx);
  const written = [...locals.lines, ...body.lines];
  const effects = outsideEffects(h, {
    contexts,
    commitsApart: cacheHost ? commitsApart(ctx, cacheHost.deployable, cacheHost.sys) : () => false,
  });
  return [
    ...routeRegistration({
      api,
      route,
      h,
      ctx,
      contexts,
      tenancyHost,
      request,
      answers,
      effects,
      counts: entryLimits(h, ctx).length > 0 || start?.dispatch.counted === true,
      waits: start
        ? start.dispatch.waits === true
        : ctx.queryHandlers.includes(h as (typeof ctx.queryHandlers)[number]) &&
          callsOutside(h, contexts),
    }),
    ...framed(h, passesOn, written, database),
    `  },`,
    ...knownBeside(
      readsLinkTenant(api.name, route, ctx, cacheHost) ? [LINK_TENANT_PARAM] : [],
      surface && request.bodySlots.length > 0
        ? readOnlyInputFields(
            h,
            ctx,
            request.bodySlots.map((s) => s.wire),
            api.name,
            surface,
          )
        : [],
    ),
    `);`,
  ];
}

/** The keys the route knows beside its declared ones (`KnownBeside`), as the last
 *  argument of `serve()`; none, no argument. */
function knownBeside(query: readonly string[], readOnly: readonly string[]): string[] {
  const given = Object.entries({ query, readOnly }).filter(([, keys]) => keys.length > 0);
  if (given.length === 0) return [];
  return [`  { ${given.map(([k, keys]) => `${k}: ${JSON.stringify(keys)}`).join(", ")} },`];
}

/** Whether the runtime reads the tab's tenant from the query of `route`: a link a
 *  browser follows, on a deployable that consults the operating tenant. */
function readsLinkTenant(
  apiName: string,
  route: RouteIR,
  ctx: EnrichedBoundedContextIR,
  host: CacheHost | undefined,
): boolean {
  if (!host || route.method !== "GET") return false;
  const { sys, deployable } = host;
  const source = tenantSourceOf(sys, deployable);
  if (source?.kind === "path" || !tenantContextPlan(sys, deployable.contextNames, source).gate)
    return false;
  const api = sys.apis.find((a) => a.name === apiName);
  if (!api) return false;
  const links = linkOnlyRoutes([{ ...api, routes: [route] }], [ctx], sys.subdomains);
  return links.length > 0;
}
