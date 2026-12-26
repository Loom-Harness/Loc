// ---------------------------------------------------------------------------
// Explicit application/transport layer → Python / FastAPI emission
// (unfoldable-api-derivation.md, Layers 3-4; A2 slice — the Python sibling of
// the .NET A1 emitter in ../dotnet/explicit-handlers-emit.ts).
//
// Reads the explicit `commandHandler` / `queryHandler` context members and the
// `route <METHOD> "<path>" -> <Ctx>.<Handler>` api bindings shipped in #1756:
//
//   commandHandler / queryHandler → `<context>/service.py`, an
//       `async def` that constructs the repos its body touches, runs the
//       WorkflowStmtIR body (load → mutate → save), then `return <returnValue>`.
//   route <M> <p>                 → one `<api>/<aggregates>.py`
//       APIRouter whose path-op coerces each wire path param into its domain
//       type and calls the handler function.
//
// PARALLEL emitter: it reuses the workflow body machinery (`pyWorkflowStmtTarget`
// + `renderWorkflowStmtChunks`, exported from workflows-builder.ts) and the
// wire→domain coercion (`pyWireToDomain`, from routes-builder.ts), but writes its
// own handler/router shells, so the shipped workflow / routes emitters stay
// byte-identical.  The handler body renders the workflow statements, then
// `return <returnValue>` (the IR field the workflow stmt target has no arm for).
//
// FORK (differs from .NET, noted deliberately): Python has no mediator, so a
// handler is a plain `async def` in `<context>/service.py` and the router calls it
// directly.  Path params carry the wire type; the router coerces
// (`OrderId(order_id)`) before the call, so the handler receives domain-typed
// params — mirroring the .NET controller→handler split without a message bus.
//
// v1 scope (mirrors .NET A1): handler params are ids / scalars (the common REST
// case).  The response is the handler's value, UNWRAPPED — it used to ride a
// `{ "result": <value> }` envelope, which made python the lone backend to
// answer `{"result": "hi"}` where the other four answer `"hi"` (M-T6.73; node
// is the wire oracle the behavioural goldens are captured from).
//
// C2 (Python sibling of .NET C1/#1830): a handler whose return type resolves to
// an aggregate/entity projects the domain instance to its wire shape via the
// repo's `to_wire(...)` (the same projection the auto-derived read routes use) and
// annotates `-> dict[str, object]`, so the route serialises the contract, not the
// raw SQLAlchemy row.  Id / scalar / void returns are unchanged.
// ---------------------------------------------------------------------------

import { dispatchedRecord } from "../../ir/plan/command-bus.js";
import { type HatchHost, handlerHatch } from "../../ir/plan/handler-hatch.js";
import {
  bodyIsolation,
  handlerNeedsCurrentUser,
  handlerScope,
  liveLetNames,
  reposNeeded,
  serviceReadRepos,
} from "../../ir/plan/index.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import { pageMethodName, queryMethodName } from "../../ir/plan/query-method.js";
import { handlerMergePatchRecords, routedRequestSlot } from "../../ir/plan/request-slot.js";
import { handlerConcurrency, routeConcurrency } from "../../ir/plan/route-concurrency.js";
import { resolveRoute, sentHandler } from "../../ir/plan/route-handler.js";
import { routeSuccess } from "../../ir/plan/route-success.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  ApiIR,
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  ParamIR,
  PayloadIR,
  QueryHandlerIR,
  RouteIR,
  SystemIR,
} from "../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../ir/types/wire-types.js";
import { operationNameOf } from "../../ir/util/declared-request.js";
import { entryErrorTags, entryResult } from "../../ir/util/entry-result.js";
import {
  normalizeHandlerReturn,
  requestRecordFor,
  returnsBuiltRecord,
  routedAbsenceAnswers404,
} from "../../ir/util/handler-contracts.js";
import {
  type PagedRunStmt,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGates,
  pagedRunGatesUseCurrentUser,
  pagedRunSortDefault,
  requirePagedRunStmt,
} from "../../ir/util/paged-run.js";
import {
  routedErrorStatuses,
  routedParamBindings,
  routedParamSource,
} from "../../ir/util/routed-handler.js";
import { walkWorkflowStmtsDeep, workflowEmits } from "../../ir/util/walk.js";
import { writeScopeContext } from "../../ir/util/write-scope-guards.js";
import { walkExpr } from "../../ir/validate/checks/shared.js";
import { lines } from "../../util/code-builder.js";
import { hatchStub } from "../../util/hatch.js";
import { pythonWireIdent, pythonWireNeedsAlias, repositoryName, snake } from "../../util/naming.js";
import { FIND_ABSENT_DETAIL } from "../../util/repository-contract.js";
import { ROW_VERSION_COLUMN } from "../../util/row-version.js";
import { PY_IMPORTS, pyRef } from "../_imports/python.js";
import { camelId, DOMAIN_NAMES, opHandler, pythonModuleFnName } from "../_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../_workflow/stmt-target.js";
import { paramPyType, requestPyType } from "./emit/http-models.js";
import { withFieldConstraint } from "./emit/wire-constraints.js";
import {
  entryErrorPyLines,
  entryErrorStatusesPy,
  entryResultPyLines,
} from "./entry-result-emit.js";
import { pyHandlerAnnouncer } from "./handler-history.js";
import {
  hatchCtxModule,
  hatchCtxName,
  hatchRequestName,
  renderHatchCtxModule,
  renderHatchWrapper,
} from "./hatch-wrapper.js";
import { instanceVar, localNamed } from "./instance-names.js";
import {
  apiFiles,
  contextFiles,
  PYM,
  vHandler,
  vImpl,
  vImplCtx,
  vRoutes,
  vService,
} from "./layout.js";
import { type PyResponseUnion, pyResponseEntries } from "./openapi-responses-py.js";
import { pyProjectionWire } from "./projections-builder.js";
import type { PyOutputMap } from "./py-output.js";
import { type PyRenderContext, renderPyExpr, renderPyType } from "./render-expr.js";
import { resourceImportLines } from "./resource-clients.js";
import {
  PY_HTTP as H,
  PY_PAGED_CONTROLS,
  PY_REQUEST_PARAM,
  PY_SESSION_DEP,
  PY_USER_BIND,
  pyQueryParam,
  pyWireToDomain,
  repoClassRef,
} from "./routes-builder.js";
import { type PySaveLines, pySaveRenderer } from "./stamp-call.js";
import { pyConflictRaise } from "./wire-policy-py.js";
import {
  busAliasOf,
  OPEN_SAVEPOINT,
  type SentRecordResolver,
  workflowBodies,
} from "./workflow-send-emit.js";
import { pyReadRepoResolver, pyWorkflowStmtTarget } from "./workflows-builder.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The context's bus follows the handlers it dispatches to in `service.py`. */
const BUS_RANK = 1;

// Symbols beyond the shared HTTP set, as `ref()` markers (M-T9.84).
const ANY = pyRef("typing", "Any");
const DOMAIN_EVENT = pyRef(PYM.kernelEvents, "DomainEvent");

/** A handler's application module and function name: one module per handler,
 *  named for the function it defines.  `pythonModuleFn` escapes a keyword
 *  (`Def` → `def_`, which `import` could not spell) and a builtin (`All` →
 *  `all_`), so the module-level `def` never rebinds the builtin its own body or
 *  the importing router calls. */
const handlerFn = (name: string): string => pythonModuleFnName(name);
/** A handler's application function (`from <context>.service import <fn>`). */
const handlerFnRef = (name: string): string => pyRef(vHandler(name), handlerFn(name));
/** An extern handler's user impl function. */
const externImplRef = (name: string): string => pyRef(vImpl(name), externImplFn(name));
/** The dispatcher a handler's repositories are constructed with. */
const dispatcherFor = (hasDispatch: boolean): string =>
  hasDispatch ? `${H.make_dispatcher}(session)` : `${H.NoopDomainEventDispatcher}()`;

/** A handler's params FLATTENED for the FastAPI `def` signature + request body:
 *  a `command`/`query` RECORD param (M-T5.10 handler-param rewrite) expands to
 *  its fields (so the record's fields become the flat `def`/`<Handler>Body`
 *  fields, byte-identical to the flat-param form); every other param (a
 *  path-bound id / scalar / value object) passes through.  A hand-written
 *  handler's dispatch takes the same flat fields and builds the request its
 *  body receives from them. */

/** An explicit-handler route parameter.  Its wire name is the snake_cased
 *  `.ddd` name (the path token / query key the route already publishes); a
 *  keyword collision (`def`) binds under the escaped identifier with the wire
 *  name restored by `Path(alias=…)` / `Query(alias=…)` (eval item 6, ruling
 *  D2).  Every other parameter is byte-identical. */
function pyAliasedParam(name: string, type: string, source: "Path" | "Query"): string {
  const wire = snake(name);
  if (!pythonWireNeedsAlias(wire)) return `${wire}: ${type}`;
  return `${pythonWireIdent(wire)}: ${H.Annotated}[${type}, ${H[source]}(alias=${JSON.stringify(wire)})]`;
}

function flatHandlerParams(h: Handler, ctx: EnrichedBoundedContextIR): ParamIR[] {
  const out: ParamIR[] = [];
  for (const p of h.params) {
    const rec = requestRecordFor(p.type, ctx);
    if (rec) for (const f of rec.fields) out.push({ name: f.name, type: f.type });
    else out.push({ name: p.name, type: p.type });
  }
  return out;
}

/** The record-param NAMES of a handler — the body refs whose `.<field>` access
 *  resolves to the flattened field local rather than attribute access (fed to
 *  the Python render context as `recordParamNames`). */
function recordParamNames(h: Handler, ctx: EnrichedBoundedContextIR): Set<string> {
  return new Set(h.params.filter((p) => requestRecordFor(p.type, ctx)).map((p) => p.name));
}

/** The request record a handler is dispatched through (`dispatchedRecord`,
 *  the bus entry it catches), on a handler with no `paged` carrier.
 *  A `T or E` handler's dispatch answers the same tagged result the handler does.  The handler module then
 *  also exports the record class and `handle_<record>(session, command,
 *  current_user=None)`, and the route calls that, the same entry node's
 *  `dispatch<Record>` is. */
function dispatchRecord(h: Handler, ctx: EnrichedBoundedContextIR): PayloadIR | undefined {
  if (h.returnType && pagedReturn(h.returnType)) return undefined;
  const entry = dispatchedRecord(ctx, h.name);
  return entry ? ctx.payloads.find((p) => p.name === entry.record) : undefined;
}

/** The function that takes a record to its handler: `handle_<record>`, or
 *  `handle_<record>` when a handler of the context carries that name. */
function dispatchFn(ctx: EnrichedBoundedContextIR, record: string): string {
  const stem = DOMAIN_NAMES.python.stem(record);
  const name = `handle_${stem}`;
  return [...ctx.commandHandlers, ...ctx.queryHandlers].some((h) => handlerFn(h.name) === name)
    ? `dispatch_${stem}`
    : name;
}
const dispatchFnRef = (ctx: EnrichedBoundedContextIR, h: Handler, record: string): string =>
  pyRef(vHandler(h.name), dispatchFn(ctx, record));
/** A hand-written handler's record class sits in its context module, which the
 *  impl imports; a bodied handler's in its own module. */
const recordClassRef = (h: Handler, record: string): string =>
  pyRef(h.extern ? vImplCtx(h.name) : vHandler(h.name), record);

/** The record class and `handle_<record>` appended to a handler module. */
function renderPyDispatch(
  ctx: EnrichedBoundedContextIR,
  h: Handler,
  rec: PayloadIR,
  ret: string,
  usesUser: boolean,
  checksVersion: boolean,
  patches: boolean,
): string {
  return lines(
    renderPyRecordClass(rec, patches),
    "",
    "",
    renderPyDispatchFn(ctx, h, rec, ret, usesUser, checksVersion, patches),
  );
}

/** The frozen dataclass a record is dispatched as.  A record a handler applies
 *  as a merge patch (RS-47) also carries the wire keys its request had; `None`
 *  means every key was sent. */
function renderPyRecordClass(rec: PayloadIR, patches: boolean): string {
  return lines(
    `@${pyRef("dataclasses", "dataclass")}(frozen=True)`,
    `class ${rec.name}:`,
    ...(rec.fields.length
      ? rec.fields.map((f) => `    ${DOMAIN_NAMES.python.binding(f.name)}: ${renderPyType(f.type)}`)
      : ["    pass"]),
    ...(patches ? ["    patched: frozenset[str] | None = None"] : []),
  );
}

/** `handle_<record>(session, command, current_user=None)`. */
function renderPyDispatchFn(
  ctx: EnrichedBoundedContextIR,
  h: Handler,
  rec: PayloadIR,
  ret: string,
  usesUser: boolean,
  checksVersion: boolean,
  patches: boolean,
): string {
  const fields = rec.fields.map((f) => DOMAIN_NAMES.python.binding(f.name));
  const record = rec.kind === "query" ? "query" : "command";
  const args = [
    "session",
    ...fields.map((f) => `${record}.${f}`),
    ...(usesUser ? ["current_user"] : []),
    ...(checksVersion ? ["expected_version=expected_version"] : []),
    ...(patches ? [`patched=${record}.patched`] : []),
  ];
  const call = `${handlerFn(h.name)}(${args.join(", ")})`;
  const params = [
    `session: ${H.AsyncSession}`,
    `${record}: ${rec.name}`,
    ...(usesUser ? [`current_user: ${H.User} | None = None`] : []),
    ...(checksVersion ? ["expected_version: int | None = None"] : []),
  ];
  return lines(
    `async def ${dispatchFn(ctx, rec.name)}(${params.join(", ")}) -> ${ret}:`,
    usesUser ? "    if current_user is None:" : null,
    usesUser
      ? `        raise PermissionError(${JSON.stringify(`${rec.name} needs an authenticated caller`)})`
      : null,
    ret === "None" ? `    await ${call}` : `    return await ${call}`,
  );
}

// --- Extern handler (bodyless) — scaffold-once user impl module -------------
// An `extern` handler has no DSL body: the generated `<context>/service.py`
// dispatch still exists (the router imports it unchanged), but instead of a
// rendered load→mutate→save body it delegates to a scaffold-once, user-owned
// impl at `<context>/impl/<snake>_impl.py`.  The path/name is
// DETERMINISTIC and stable forever (renames orphan user code).

/** The impl function name (`PlaceOrder` → `place_order_impl`). */
const externImplFn = (name: string): string => `${DOMAIN_NAMES.python.stem(name)}_impl`;

/** The generated extern DISPATCH module: the same `async def <snake>(session,
 *  <flat request fields>[, current_user])` a bodied handler is, whose body is
 *  the wrapper `handlerHatch` describes around the user impl (gates, unit of
 *  work, the `(request, ctx)` call, commit, events).  It returns the impl's
 *  value verbatim (the impl owns the return contract). */
function renderPyExternDispatch(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  hasDispatch: boolean,
  host: HatchHost | undefined,
  busSink: PyBusEntry[] | undefined,
): string {
  const hatch = handlerHatch(h, ctx, host)!;
  const fnName = handlerFn(h.name);
  const usesUser = hatch.ctx.principal;
  const paramSig = flatHandlerParams(h, ctx).map(
    (p) => `${DOMAIN_NAMES.python.binding(p.name)}: ${renderPyType(p.type)}`,
  );
  const params = [
    `session: ${H.AsyncSession}`,
    ...paramSig,
    ...(usesUser ? [`current_user: ${H.User}`] : []),
  ].join(", ");
  const ret = h.returnType ? renderPyType(h.returnType) : "None";
  const body = renderHatchWrapper(h, hatch, ctx, {
    implFn: externImplRef(h.name),
    hasReturn: !!h.returnType,
    dispatcherExpr: dispatcherFor(hasDispatch),
    rctx: {
      thisName: "self",
      recordParamNames: recordParamNames(h, ctx),
      readRepoArgs: pyReadRepoResolver(ctx),
      queryMethod: (retrieval) => queryMethodName(ctx, retrieval),
    },
  });
  const rec = dispatchRecord(h, ctx);
  if (rec) busSink?.push({ handler: h, record: rec.name, ret, usesUser });
  return lines(
    `"""${h.name} application handler (extern dispatch).  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "",
    "",
    `async def ${fnName}(${params}) -> ${ret}:`,
    body.join("\n"),
    ...(rec ? ["", "", renderPyDispatchFn(ctx, h, rec, ret, usesUser, false, false)] : []),
    "",
  );
}

/** The scaffold-once user impl stub — `<context>/impl/<snake>_impl.py`.
 *  Takes `(request, ctx)`; raises `ExternNotImplementedError` (answered 501)
 *  until the user fills it in (marker on line 1 → the CLI writer preserves it
 *  on regen). */
function renderPyExternImpl(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  host: HatchHost | undefined,
): string {
  const hatch = handlerHatch(h, ctx, host)!;
  const implFn = externImplFn(h.name);
  const ret = h.returnType ? renderPyType(h.returnType) : "None";
  const kind = hatch.role === "query" ? "queryHandler" : "commandHandler";
  const msg = `extern ${kind} '${h.name}' is not implemented — fill in ${contextFiles(ctx.name).impl(DOMAIN_NAMES.python.stem(h.name))}`;
  return lines(
    "# This file is yours: it is written only when it is missing, and",
    "# regeneration never overwrites it, so your implementation survives.",
    "# Replace the `raise` with the extern handler's real logic.",
    '"""Hand-written extern handler implementation."""',
    "",
    `from ${PYM.errors} import ExternNotImplementedError`,
    PY_IMPORTS,
    "",
    "",
    `async def ${implFn}(request: ${pyRef(hatchCtxModule(h), hatchRequestName(h, hatch))}, ctx: ${pyRef(hatchCtxModule(h), hatchCtxName(h))}) -> ${ret}:`,
    `    raise ExternNotImplementedError(`,
    `        ${JSON.stringify(msg)}`,
    `    )`,
    "",
  );
}

/** The repos a handler body references (repo loads + exit-saves), keyed by
 *  repo name → aggregate name.  The handler constructs `<Agg>Repository(...)`
 *  for each and the workflow stmt target names the handle `pythonIdent(repoName)`.
 *  INSERTION ORDER is load-bearing (two call sites iterate `repos` directly
 *  to emit per-repo lines/params), so this keeps the original per-kind
 *  ordering exactly — `walkWorkflowStmtsDeep`'s uniform pre-order visits a
 *  `for-each`'s `savesPerIteration` too early relative to it.
 *
 *  Rides `walkWorkflowStmtChildren` (wave-2 packet 2.3) for the RECURSION
 *  step only (the exhaustive, `never`-checked "which kinds nest further
 *  bodies" fact `walk.ts` owns) while keeping this function's own ordering
 *  around it. */
function collectRepos(h: Handler): Map<string, string> {
  return new Map(reposNeeded([h.statements], h.savesAtExit).map((r) => [r.repoName, r.aggName]));
}

/** Whether the handler needs the actor: its body reads `currentUser` (a
 *  `requires` gate or an expression), or it calls an operation whose
 *  remaining body takes a trailing `current_user` or whose hoisted gate reads
 *  it at the call site.  Either way the
 *  handler takes `current_user` and its route binds it; a handler that does
 *  neither stays byte-identical to a no-user handler. */
function handlerUsesUser(h: Handler, ctx: EnrichedBoundedContextIR): boolean {
  return handlerNeedsCurrentUser(h, ctx);
}

/** Whether the handler's bus entry takes the caller: a hand-written handler by
 *  its hatch's principal, a bodied one by what its body reads. */
function entryUsesUser(h: Handler, ctx: EnrichedBoundedContextIR, host?: HatchHost): boolean {
  return handlerHatch(h, ctx, host)?.ctx.principal ?? handlerUsesUser(h, ctx);
}

/** Recover the synthesized `repo-run` statement of a paged-run queryHandler
 *  (`queryHandler H(...): <Agg> paged { let r = Repo.run(<Criterion>(args));
 *  return r }`) — the shape enrich synthesized the paged FIND for.  Returns the
 *  statement (carrying the repo/aggregate + paged find method name
 *  `retrievalName` = `findAllBy<Criterion>` + the criterion args), or throws if
 *  the handler doesn't match the supported shape. */
function pagedRunStmt(h: Handler, ctx: EnrichedBoundedContextIR): PagedRunStmt {
  const run = requirePagedRunStmt(h, ctx.name);
  return run;
}

/** Render the handler module for a paged-run queryHandler.  The `async def`
 *  constructs the aggregate's repository, calls the synthesized paged FIND
 *  method (`find_all_by_<criterion>`) with the criterion args + page/pageSize/
 *  sort/dir, and returns the `{items,page,pageSize,total,totalPages}` envelope
 *  with items wire-projected via the repo's `to_wire(...)`.  Reuses the #1904
 *  paged-find repo method (already emitted onto the repository because the
 *  synthesized FIND is in its `finds`). */
function renderPagedRunHandlerModule(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  hasDispatch: boolean,
): string {
  const fnName = handlerFn(h.name);
  const run = pagedRunStmt(h, ctx);
  const repoVar = DOMAIN_NAMES.python.binding(run.repoName);
  const self = instanceVar({ name: run.aggName });
  const dispatcherExpr = dispatcherFor(hasDispatch);
  // A `query` record param flattens to its fields (the handler's signature
  // carries them as locals), so `query.rgn` resolves to the bare field local.
  const rctx: PyRenderContext = { thisName: "self", recordParamNames: recordParamNames(h, ctx) };
  const critArgs = pagedRunArgs(run).map((a) => renderPyExpr(a, rctx));
  const callArgs = [...critArgs, "page", "page_size", "sort", "dir"].join(", ");
  // A masked aggregate redacts its response fields fail-closed (authorization.md
  // §5) — the paged run's items are a RESPONSE boundary, so route through
  // `to_wire_masked` when the run's aggregate declares a `mask unless` field.
  const runAgg = ctx.aggregates.find((a) => a.name === run.aggName);
  const runWire = runAgg && aggregateWireMasked(runAgg) ? "to_wire_masked" : "to_wire";
  // The handler's `requires` gates (`pagedHandler(requires:)` splices one) —
  // a 403 before the repo is touched; a gate reading `currentUser` takes the
  // actor as a trailing param the route binds.
  const usesUser = pagedRunGatesUseCurrentUser(h);
  const gateLines = renderWorkflowStmtChunks(
    pagedRunGates(h),
    pyWorkflowStmtTarget(rctx, ctx, new Set(), pySaveRenderer([], ctx.aggregates)),
    "    ",
  ).flat();
  const sigParams = [
    `session: ${H.AsyncSession}`,
    ...flatHandlerParams(h, ctx).map(
      (p) => `${DOMAIN_NAMES.python.binding(p.name)}: ${renderPyType(p.type)}`,
    ),
    ...(usesUser ? [`current_user: ${H.User}`] : []),
    "page: int",
    "page_size: int",
    "sort: str",
    "dir: str",
  ].join(", ");
  const def = lines(
    `async def ${fnName}(${sigParams}) -> dict[str, object]:`,
    ...gateLines,
    `    ${repoVar} = ${repoClassRef(run.aggName)}(session, ${dispatcherExpr})`,
    `    __result = await ${repoVar}.${DOMAIN_NAMES.python.op(pageMethodName(ctx, run.aggName, pagedRunFindName(run)))}(${callArgs})`,
    "    return {",
    `        "items": [${repoVar}.${runWire}(${self}) for ${self} in __result.items],`,
    '        "page": __result.page,',
    '        "pageSize": __result.page_size,',
    '        "total": __result.total,',
    '        "totalPages": __result.total_pages,',
    "    }",
  );
  return lines(
    `"""${h.name} application handler.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "",
    "",
    def,
    "",
  );
}

/** Render the handler `async def` body: repo construction, the WorkflowStmtIR
 *  sequence, exit-saves, then `return <returnValue>`. */
function renderHandlerModule(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  hasDispatch: boolean,
  /** The composed system, for the `<resource>_<verb>` helper imports a handler
   *  body's resource-ops need.  A `commandHandler` / `queryHandler` body is one
   *  of the two sites the IR gate declares LEGAL for a resource-op, but this
   *  module derived no resource import — so the emitted `await
   *  sales_files_put(...)` referenced an undefined name (F821 / NameError at
   *  request time).  Same helper the workflow leg uses. */
  sys?: SystemIR,
  /** Receives the bus entry of a handler dispatched through its record. */
  busSink?: PyBusEntry[],
  host?: HatchHost,
  /** A workflow `send` reaches this handler, so it may run inside a
   *  transaction its caller holds: an expected-failure answer then rolls back
   *  to a savepoint taken on entry instead of the whole transaction. */
  joined = false,
): string {
  // Extern handler: no DSL body — the dispatch is the wrapper around the
  // scaffold-once user impl module (emitted separately in `emitPyExplicitHandlers`).
  if (h.extern) return renderPyExternDispatch(h, ctx, hasDispatch, host, busSink);
  // paged-run queryHandler: a `paged` carrier return can't flow through the
  // generic `wireTypeInfo` projection below, so it takes a dedicated module.
  if (h.returnType && pagedReturn(h.returnType)) {
    return renderPagedRunHandlerModule(h, ctx, hasDispatch);
  }
  const fnName = handlerFn(h.name);
  const usesUser = handlerUsesUser(h, ctx);
  // The write's `If-Match` check (`handlerConcurrency`): a stale expected
  // version, passed in by a route that read the header, refuses right after
  // the load.  Python sends no `ETag` on any route.
  const cc = handlerConcurrency(ctx, h);
  const checksVersion = !!cc?.readsIfMatch;
  // A handler that applies a merge patch (RS-47) reads which keys its request
  // carried (`patched`; `None` means every key was sent).
  const patches = handlerMergePatchRecords(ctx, h).size > 0;

  // A `command`/`query` RECORD param (M-T5.10 handler-param rewrite) FLATTENS
  // into its fields — the `def` signature carries the flat domain-typed fields
  // (byte-identical to the flat-param form) — and the body's `cmd.<field>`
  // resolves to the flat field local via `recordParamNames` on the render ctx.
  const records = recordParamNames(h, ctx);
  // Read-repo wiring (domain-services.md rev. 4, M-T5.14's python arm).  A
  // `reading`-tier domain-service operation declares one repository parameter
  // per repo it reads, and the ORCHESTRATOR supplies the handle.  A `workflow`
  // is not the only orchestrator: an explicit `commandHandler`/`queryHandler`
  // can call one too, and this emitter supplied no resolver — so the call
  // rendered port-less and un-awaited (`free = is_holder_free(holder)` against
  // an `async def is_holder_free(accounts, holder)`), arity-short by exactly the
  // number of ports.  Resolver, port collection and the shared
  // `readReposForOperation` derivation are the workflow builder's, not a second
  // copy.  A PURE service call has zero ports → byte-identical.
  const rctx: PyRenderContext = {
    thisName: "self",
    recordParamNames: records,
    readRepoArgs: pyReadRepoResolver(ctx),
    queryMethod: (retrieval) => queryMethodName(ctx, retrieval),
  };
  const params = [
    `session: ${H.AsyncSession}`,
    ...flatHandlerParams(h, ctx).map(
      (p) => `${DOMAIN_NAMES.python.binding(p.name)}: ${renderPyType(p.type)}`,
    ),
    ...(usesUser ? [`current_user: ${H.User}`] : []),
    ...(checksVersion ? ["expected_version: int | None = None"] : []),
    ...(patches ? ["patched: frozenset[str] | None = None"] : []),
  ].join(", ");

  const repos = collectRepos(h);
  // …and the handles have to EXIST: a repository the handler's own body never
  // touches, read only through a service port, still needs constructing here.
  // Appended after the handler's own repos, de-duplicated by repo name, so a
  // port-less handler stays byte-identical.
  for (const port of serviceReadRepos(h.statements, [], ctx)) {
    if (!repos.has(port.repo)) repos.set(port.repo, port.aggregate);
  }
  const dispatcherExpr = dispatcherFor(hasDispatch);

  // C2 (Python sibling of .NET C1/#1830): a handler returning an aggregate/entity
  // projects the domain (SQLAlchemy) instance to its wire shape via the repo's
  // `to_wire(...)` — the same projection the auto-derived read routes use — so the
  // route serialises the contract, not the raw ORM row. Id / scalar / void returns
  // are unchanged. A scaffolded read DECLARES a `<Agg>Response` return, which
  // `normalizeHandlerReturn` maps back to the entity so the projection fires (and
  // a COLLECTION return maps each element). When projecting, the annotation becomes
  // `dict[str, object]` (or `list[dict[str, object]]`), NOT the aggregate class
  // (which would need a domain import the module never made).
  const er = entryResult(h);
  const normRet = er ? undefined : normalizeHandlerReturn(h.returnType, ctx);
  let projectRepoHandle: string | undefined;
  let projectIsCollection = false;
  let projectVar = localNamed("row");
  // A `mask unless` aggregate redacts its response fields fail-closed
  // (authorization.md §5) — a handler that projects such an aggregate to a
  // RESPONSE routes through `to_wire_masked`.
  let projectWire = "to_wire";
  // A projection return goes out through the projection's own wire step, the
  // one its read routes use.
  const projRet = projectionReturnOf(h);
  if (normRet && !projRet) {
    const info = wireTypeInfo(normRet, "response");
    // Only an aggregate has a repository to project through; a returned
    // record (`payload`/`response`) is already its own wire body.
    if (info.refKind === "entity" && ctx.aggregates.some((a) => a.name === info.base)) {
      projectIsCollection = info.isCollection;
      projectVar = instanceVar({ name: info.base });
      const projAgg = ctx.aggregates.find((a) => a.name === info.base);
      if (projAgg && aggregateWireMasked(projAgg)) projectWire = "to_wire_masked";
      for (const [repo, agg] of repos) {
        if (agg === info.base) {
          projectRepoHandle = DOMAIN_NAMES.python.binding(repo);
          break;
        }
      }
      // The return aggregate was never loaded (e.g. a freshly created entity):
      // construct a repo purely to project it, keyed by its plural name.
      if (!projectRepoHandle) {
        const repoName = repositoryName(info.base);
        projectRepoHandle = DOMAIN_NAMES.python.binding(repoName);
        repos.set(repoName, info.base);
      }
    }
  }
  // An expected-failure result's aggregate arms project through their repo.
  if (er) {
    for (const arm of er.arms) {
      if (arm.kind === "aggregate" && ![...repos.values()].includes(arm.name)) {
        repos.set(repositoryName(arm.name), arm.name);
      }
    }
  }
  const ret = er
    ? "dict[str, object]"
    : projRet
      ? projRet.many
        ? "list[dict[str, object]]"
        : "dict[str, object]"
      : projectRepoHandle
        ? projectIsCollection
          ? "list[dict[str, object]]"
          : "dict[str, object]"
        : returnsBuiltRecord(normRet)
          ? // A record body renders as a dict literal (its wire body).
            "dict[str, object]"
          : normRet
            ? renderPyType(normRet)
            : "None";
  const repoLines = [...repos].map(
    ([repo, agg]) =>
      `    ${DOMAIN_NAMES.python.binding(repo)} = ${repoClassRef(agg)}(session, ${dispatcherExpr})`,
  );

  // A dead `let` would trip ruff F841 — keep the used set current by folding the
  // returnValue's let refs into it (the shared collector only scans statements).
  const usedLets = liveLetNames(h.statements, h.savesAtExit);
  walkExpr(h.returnValue, (n) => {
    if (n.kind === "ref" && (n.refKind === "let" || n.refKind === "match-binding")) {
      usedLets.add(n.name);
    }
  });
  // A command handler is one transaction (`bodyIsolation`): the
  // request's session commits once the route answers below 400, so a save
  // commits with the rest and never on its own.  A query handler runs in none.
  const saveEach = pySaveRenderer(h.statements, ctx.aggregates);
  const renderSave: PySaveLines = bodyIsolation(
    handlerScope(h, (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command"),
  ).holdsTransaction
    ? saveEach
    : (save, indent) => [
        ...saveEach(save, indent),
        `${indent}await ${pyRef(PYM.dbTransaction, "commit_save")}(session)`,
      ];
  const announcer = pyHandlerAnnouncer(ctx, h.savesAtExit, (agg) => {
    const repo = [...repos].find(([, a]) => a === agg)?.[0];
    return repo === undefined ? undefined : DOMAIN_NAMES.python.binding(repo);
  });
  const stmtLines = renderWorkflowStmtChunks(
    h.statements,
    announcer.wrap(
      pyWorkflowStmtTarget(rctx, ctx, usedLets, renderSave, writeScopeContext(h.statements, ctx)),
    ),
    "    ",
  ).flatMap((chunk, i) =>
    cc?.readsIfMatch && i === cc.loadIndex
      ? [
          ...chunk,
          `    if expected_version is not None and expected_version != ${DOMAIN_NAMES.python.binding(cc.loadedVar)}.${ROW_VERSION_COLUMN}:`,
          `        ${pyConflictRaise(H.ConcurrencyError, cc.aggregate.name, renderPyExpr(cc.idArg, rctx))}`,
        ]
      : chunk,
  );
  const saveLines = h.savesAtExit.flatMap((s) => [
    ...renderSave(s, "    "),
    ...announcer.afterSave(s.name, "    "),
  ]);
  // An `emit` collects onto `workflow_events`, dispatched once the body and
  // its saves have run — the workflow route's event sink.
  const hasEmit = workflowEmits(h.statements).length > 0;
  const emitSinkLines = hasEmit ? [`    workflow_events: list[${DOMAIN_EVENT}] = []`] : [];
  const emitDispatchLines = hasEmit
    ? [
        `    dispatcher = ${dispatcherExpr}`,
        "    for __event in workflow_events:",
        "        await dispatcher.dispatch(__event)",
      ]
    : [];
  // A `T?` entity return answers its miss as the find-absence 404: bind the
  // value once, refuse None, project the binding (`to_wire(None)` would raise).
  const absentIs404 = !!projectRepoHandle && routedAbsenceAnswers404(h, ctx);
  const returnValueExpr = h.returnValue
    ? absentIs404
      ? "__found"
      : renderPyExpr(h.returnValue, rctx)
    : null;
  const absentLines =
    absentIs404 && h.returnValue
      ? [
          `    __found = ${renderPyExpr(h.returnValue, rctx)}`,
          `    if __found is None:`,
          `        raise ${H.AggregateNotFoundError}(${JSON.stringify(FIND_ABSENT_DETAIL)})`,
        ]
      : [];
  const projWire = projRet
    ? pyRef(PYM.projectionsRoutes, pyProjectionWire({ name: projRet.name }))
    : undefined;
  const returnExpr = returnValueExpr
    ? projRet
      ? projRet.many
        ? `[${projWire}(__row) for __row in ${returnValueExpr}]`
        : `${projWire}(${returnValueExpr})`
      : projectRepoHandle
        ? projectIsCollection
          ? `[${projectRepoHandle}.${projectWire}(${projectVar}) for ${projectVar} in ${returnValueExpr}]`
          : `${projectRepoHandle}.${projectWire}(${returnValueExpr})`
        : returnValueExpr
    : null;
  // An expected-failure answer of a handler a send reaches undoes the
  // handler's own part and no more: the caller may hold a transaction with
  // earlier writes.
  const errorTags = er ? entryErrorTags(er) : [];
  const savepoint = joined && !!er && h.returnType?.kind === "union" && errorTags.length > 0;
  const returnLines =
    er && h.returnType?.kind === "union"
      ? [
          ...entryResultPyLines(
            er,
            h.returnType,
            (e) => renderPyExpr(e, rctx),
            ctx,
            "    ",
            "handler_result",
            (agg) =>
              DOMAIN_NAMES.python.binding(
                [...repos].find(([, a]) => a === agg)?.[0] ?? repositoryName(agg),
              ),
          ),
          ...(savepoint
            ? [
                `    if handler_result["type"] in (${errorTags.map((t) => JSON.stringify(t)).join(", ")},):`,
                "        await __savepoint.rollback()",
                "    else:",
                "        await __savepoint.release()",
              ]
            : []),
          "    return handler_result",
        ]
      : returnExpr
        ? [`    return ${returnExpr}`]
        : [];

  const bodyLines = [
    ...(savepoint ? [`    __savepoint = await ${OPEN_SAVEPOINT}(session)`] : []),
    ...repoLines,
    ...emitSinkLines,
    ...stmtLines,
    ...saveLines,
    ...emitDispatchLines,
    ...absentLines,
    ...returnLines,
  ];
  const body = bodyLines.length > 0 ? bodyLines.join("\n") : "    pass";

  const rec = dispatchRecord(h, ctx);
  if (rec) busSink?.push({ handler: h, record: rec.name, ret, usesUser });
  const def = `async def ${fnName}(${params}) -> ${ret}:\n${body}\n${
    rec ? `\n\n${renderPyDispatch(ctx, h, rec, ret, usesUser, checksVersion, patches)}\n` : ""
  }`;

  // Import scan: blank string literals, then look for whole-word references.
  const scan = def.replace(/"(?:\\.|[^"\\])*"/g, '""');
  const refersTo = (n: string): boolean => new RegExp(`\\b${n}\\b`).test(scan);
  // Resource verb-helper imports for any `<resource>.<verb>(...)` this handler
  // body calls — filtered to the ones the rendered `def` actually names, so a
  // handler doing no resource I/O emits nothing and stays byte-identical.
  const resourceImports = sys
    ? resourceImportLines(sys, h.statements).filter((line) => {
        const named = line.slice(line.indexOf(" import ") + 8).split(", ");
        return named.some((fn) => refersTo(fn));
      })
    : [];

  return lines(
    `"""${h.name} application handler.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    ...resourceImports,
    "",
    "",
    def,
  );
}

/** Emit every explicit handler of a context into its `service.py` (the
 *  request / context modules and user impls of hand-written handlers beside
 *  it).  A no-op for a context with none. */
export function emitPyExplicitHandlers(
  ctx: EnrichedBoundedContextIR,
  out: PyOutputMap,
  hasDispatch: boolean,
  sys?: SystemIR,
  /** The hosting deployable: the hand-written handler's plan reads it to
   *  decide whether a caller is on its `ctx`. */
  host?: HatchHost,
  /** The handlers a workflow `send` reaches (`sentHandlerNames`). */
  sentHandlers: ReadonlySet<string> = new Set(),
): void {
  const handlers = [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])];
  if (handlers.length === 0) return;
  const files = contextFiles(ctx.name);
  const doc = `"""${ctx.name} application handlers.  Auto-generated."""`;
  const hasExtern = handlers.some((h) => h.extern);
  if (hasExtern) out.set(files.implInit, "");
  const bus: PyBusEntry[] = [];
  for (const h of handlers) {
    out.addPart(
      files.service,
      doc,
      renderHandlerModule(
        h,
        ctx,
        hasDispatch,
        sys,
        bus,
        host,
        sentHandlers.has(`${ctx.name}.${h.name}`),
      ),
    );
    // Extern: the generated request/context module and the scaffold-once user
    // impl the dispatch above calls.
    if (h.extern) {
      out.set(
        files.implCtx(handlerFn(h.name)),
        renderHatchCtxModule(h, handlerHatch(h, ctx, host)!, ctx),
      );
      out.set(
        files.impl(DOMAIN_NAMES.python.stem(h.name)),
        hatchStub(renderPyExternImpl(h, ctx, host), `${ctx.name}.${h.name}`),
      );
    }
  }
  if (bus.length > 0) out.addPart(files.service, doc, renderPyBus(ctx, bus), BUS_RANK);
}

/** The handlers the workflow bodies of `contexts` send to, as
 *  `<context>.<handler>`. */
export function sentHandlerNames(
  contexts: readonly EnrichedBoundedContextIR[],
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const ctx of contexts)
    for (const wf of ctx.workflows)
      for (const body of workflowBodies(wf))
        for (const st of body)
          walkWorkflowStmtsDeep(st, (n) => {
            if (n.kind !== "send") return;
            const target = contexts.find((c) => c.name === n.context);
            const routed = target && sentHandler(target, n.record);
            if (routed) out.add(`${n.context}.${routed.handler.name}`);
          });
  return out;
}

/** The request a workflow `send` of `<context>.<record>` constructs: the
 *  record's one handler, the context's bus that runs it and whether the handler
 *  reads the caller.  Undefined for a record no handler catches, one a workflow
 *  `create` catches, or a `paged` handler (neither has a request record). */
export function sentRecordResolver(
  contexts: readonly EnrichedBoundedContextIR[],
  host?: HatchHost,
): SentRecordResolver {
  return (context, record) => {
    const ctx = contexts.find((c) => c.name === context);
    const routed = ctx && sentHandler(ctx, record);
    const rec = routed && dispatchRecord(routed.handler, ctx);
    if (!ctx || !routed || !rec) return undefined;
    const h = routed.handler;
    return {
      recordModule: h.extern ? vImplCtx(h.name) : vHandler(h.name),
      recordName: rec.name,
      busModule: vService(ctx.name),
      busAlias: busAliasOf(ctx.name),
      usesUser: entryUsesUser(h, ctx, host),
      fields: rec.fields,
    };
  };
}

/** One record dispatched through its handler module's `handle_<record>`. */
interface PyBusEntry {
  handler: Handler;
  record: string;
  /** The dispatch's declared result type. */
  ret: string;
  /** The dispatch takes the caller's user. */
  usesUser: boolean;
}

/** `<context>/service.py`: the context's typed bus.  `send` is
 *  overloaded per record, each overload answering that record's result type,
 *  and matches the record's class; `assert_never` makes `mypy --strict` reject
 *  a record with no case.  Nothing is looked up by name at run time. */
function renderPyBus(ctx: EnrichedBoundedContextIR, entries: readonly PyBusEntry[]): string {
  const anyUser = entries.some((e) => e.usesUser);
  const user = anyUser ? `, current_user: ${H.User} | None = None` : "";
  const cls = (e: PyBusEntry): string => recordClassRef(e.handler, e.record);
  const single = entries.length === 1;
  return lines(
    `"""${ctx.name} command bus.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "",
    "",
    `BusRequest = ${entries.map(cls).join(" | ")}`,
    // A single overload is a mypy error: a one-record bus is a plain function.
    ...(single
      ? []
      : entries.flatMap((e) => [
          "",
          "",
          `@${pyRef("typing", "overload")}`,
          `async def send(session: ${H.AsyncSession}, request: ${cls(e)}${user}) -> ${e.ret}: ...`,
        ])),
    "",
    "",
    `async def send(session: ${H.AsyncSession}, request: BusRequest${user}) -> ${single ? entries[0]!.ret : "object"}:`,
    "    match request:",
    ...entries.flatMap((e) => {
      const call = `${dispatchFnRef(ctx, e.handler, e.record)}(session, request${e.usesUser ? ", current_user" : ""})`;
      return [
        `        case ${cls(e)}():`,
        ...(e.ret === "None"
          ? [`            await ${call}`, ...(single ? [] : ["            return None"])]
          : [`            return await ${call}`]),
      ];
    }),
    "        case _:",
    `            ${pyRef("typing", "assert_never")}(request)`,
  );
}

/** Snake-case the `{param}` placeholders of a route path (`/orders/{orderId}`
 *  → `/orders/{order_id}`) so the FastAPI path params match the emitted
 *  snake_case function params. */
function snakePath(path: string): string {
  return path.replace(/\{([^}]+)\}/g, (_m, name: string) => `{${snake(name)}}`);
}

/** Emit the path-op for a paged-run queryHandler route.  A paged read is a GET:
 *  path-bound params (`{token}`) stay URL path params (coerced), the rest ride
 *  the query string, joined by page/pageSize/sort/dir controls (defaulted).
 *  The op calls the paged handler module — which constructs the repo, runs the
 *  synthesized paged FIND, and returns the wire envelope — and returns it. */
function emitPagedRunRoute(r: RouteIR, h: Handler, ctx: EnrichedBoundedContextIR): string {
  // One wire slot per flat param or per field of a `query` record param.
  const slots = routedParamBindings(r, h, ctx).flatMap((b) => b.slots);
  const pathParams = slots.filter((s) => s.source === "path");
  const queryParams = slots.filter((s) => s.source !== "path");
  const method = r.method.toLowerCase();
  const path = snakePath(r.path);
  const opId = camelId(opHandler(h.name));
  const routeName = `${DOMAIN_NAMES.python.stem(h.name)}_route`;
  const usesUser = pagedRunGatesUseCurrentUser(h);
  // Non-default params first (Python signature order): path + criterion query
  // params + session, then the defaulted pagination controls.
  const sig = [
    ...pathParams.map((p) => pyAliasedParam(p.name, paramPyType(p.type, ctx), "Path")),
    ...queryParams.map((p) => pyAliasedParam(p.name, paramPyType(p.type, ctx), "Query")),
    ...(usesUser ? [PY_REQUEST_PARAM] : []),
    "session: SessionDep",
    ...PY_PAGED_CONTROLS,
    `sort: str = ${JSON.stringify(pagedRunSortDefault(h, ctx))}`,
    `dir: str = "asc"`,
  ].join(", ");
  // Call args in handler-param order (each wire→domain coerced), then the
  // pagination controls (pageSize → the handler's snake `page_size`).
  const callArgs = [
    "session",
    ...slots.map((s) => pyWireToDomain(DOMAIN_NAMES.python.binding(s.name), s.type, ctx)),
    ...(usesUser ? ["current_user"] : []),
    "page",
    "pageSize",
    "sort",
    "dir",
  ].join(", ");
  return lines(
    `@router.${method}("${path}", operation_id="${opId}"${routedResponsesKwarg(undefined, r, h, ctx)})`,
    `async def ${routeName}(${sig}) -> dict[str, object]:`,
    usesUser ? PY_USER_BIND : null,
    `    return await ${handlerFnRef(h.name)}(${callArgs})`,
  );
}

/** The `<Agg>Response` model a routed handler's SINGLE entity return
 *  wire-projects to, as an import marker for the owning aggregate's routes
 *  module — or undefined for a scalar / id / collection return, which node
 *  publishes untyped too. */
function routedResponseModel(h: Handler, ctx: EnrichedBoundedContextIR): string | undefined {
  const norm = normalizeHandlerReturn(h.returnType, ctx);
  if (!norm) return undefined;
  const info = wireTypeInfo(norm, "response");
  if (info.refKind !== "entity" || info.isCollection) return undefined;
  const owning =
    ctx.aggregates.find((a) => a.name === info.base) ??
    ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base));
  return owning ? pyRef(vRoutes(owning.name), `${info.base}Response`) : undefined;
}

/** The FastAPI `responses=` kwarg a routed path-op declares: the 200 body
 *  model for a single entity return, then the shared `routedErrorStatuses`
 *  set every backend publishes for the route.  An expected-failure result
 *  (`union`) names its success body at 200 and its error arms' problem bodies
 *  at their statuses instead.  Documentation only: the route still returns the
 *  handler's projected value as-is (`-> Any`). */
function routedResponsesKwarg(
  model: string | undefined,
  r: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  /** The statuses an expected-failure result's error arms answer. */
  extra: readonly number[] = [],
  union?: PyResponseUnion,
): string {
  const routed = routedErrorStatuses(r, h, ctx);
  const added = extra.filter((st) => !routed.includes(st));
  const statuses = added.length > 0 ? [...routed, ...added].sort((a, b) => a - b) : routed;
  const entries = [
    ...(model ? [`200: {"model": ${model}, "description": "OK"}`] : []),
    ...pyResponseEntries(statuses, union),
  ];
  return `, responses={${entries.join(", ")}}`;
}

/** Emit one APIRouter per served api whose route list is non-empty:
 *  `<api>/<aggregates>.py`.  Each `route` becomes a path-op that
 *  coerces its wire path params into the domain types and calls the handler
 *  function.  Returns whether a file was emitted (so main can register it). */
export function emitPyExplicitRouteRouter(
  api: Pick<ApiIR, "name" | "routeStatuses">,
  routes: readonly RouteIR[],
  contexts: readonly EnrichedBoundedContextIR[],
  out: Map<string, string>,
  /** The hosting deployable: decides whether a hand-written handler takes the caller. */
  host?: HatchHost,
): boolean {
  if (routes.length === 0) return false;
  const byName = new Map<string, EnrichedBoundedContextIR>(contexts.map((c) => [c.name, c]));

  const modelBlocks: string[] = [];
  const routeBlocks: string[] = [];

  for (const r of routes) {
    const resolved = resolveRoute(r, byName);
    if (!resolved) continue;
    const ctx = resolved.context;
    const { routed } = resolved;
    const cmd = routed.kind === "command" ? routed.handler : undefined;
    const qry = routed.kind === "query" ? routed.handler : undefined;
    const h = routed.handler;

    // paged-run queryHandler: a GET whose criterion params ride the query
    // string alongside page/pageSize/sort/dir; it calls the paged handler
    // module (which builds the `{items,…}` envelope) and returns it directly.
    if (h.returnType && pagedReturn(h.returnType)) {
      routeBlocks.push(emitPagedRunRoute(r, h, ctx));
      continue;
    }

    const usesUser = entryUsesUser(h, ctx, host);
    // An expected-failure result answers its error arms here, at their mapped
    // status (the 4xx rolls the request's transaction back).
    const er = h.extern ? undefined : entryResult(h);
    // The route reads `If-Match` where its handler checks the loaded version
    // (`routeConcurrency`), and hands the parsed tag to the handler.
    const ifMatch = !!routeConcurrency(r, ctx, h)?.readsIfMatch;
    // Split params: those bound by a `{token}` in the route path stay URL path
    // params (wire type + call-site coercion); every other param rides in ONE
    // `body: <Handler>Body` request model. A bare Pydantic-model param would be
    // inferred as THE body (fields at top level) and a bare scalar as a query
    // param, so multiple body params must collect into a single model. (Python
    // sibling of the .NET `[FromBody] <Handler>Body` split — B1/#1822.)
    // A `command`/`query` RECORD param FLATTENS into its fields (the Pydantic
    // `<Handler>Body` + call args carry the flat fields, byte-identical to the
    // flat-param form; a record's field binds from the SAME request location an
    // equivalent flat param would — path if its name is a route `{token}`, else
    // the body). Then split on the route `{token}`s as before.  On a bodyless
    // method (GET / DELETE) the unbound params ride the query string instead
    // (`routedParamSource`), keyed by their `.ddd` name exactly as a declared
    // find's query params are.
    const effParams = flatHandlerParams(h, ctx);
    const source = (p: ParamIR) => routedParamSource(p.name, r, false);
    const pathParams = effParams.filter((p) => source(p) === "path");
    const queryParams = effParams.filter((p) => source(p) === "query");
    const bodyParams = effParams.filter((p) => source(p) === "body");

    // The derived request this route carries (`routedRequestSlot`) binds the
    // derived router's own request model, so the body is judged — its NUL
    // refusal, its rules, its merge patch — as the derived route's is.
    const request = routedRequestSlot(ctx, r, h);
    const patches = handlerMergePatchRecords(ctx, h).size > 0;
    let bodyModelName: string | undefined;
    if (request) {
      const { slot } = request;
      bodyModelName = pyRef(
        vRoutes(slot.aggregate.name),
        slot.kind === "create"
          ? `Create${slot.aggregate.name}Request`
          : `${DOMAIN_NAMES.python.type(operationNameOf(ctx.payloads, slot.aggregate, slot.operation!.name))}Request`,
      );
    } else if (bodyParams.length > 0) {
      bodyModelName = `${h.name}Body`;
      modelBlocks.push(
        lines(
          `class ${bodyModelName}(${H.BaseModel}):`,
          ...bodyParams.map((p) =>
            withFieldConstraint(snake(p.name), requestPyType(p.type, ctx), undefined),
          ),
        ),
      );
    }
    const sig = [
      ...pathParams.map((p) => pyAliasedParam(p.name, paramPyType(p.type, ctx), "Path")),
      ...queryParams.map((p) => pyQueryParam(p.name, paramPyType(p.type, ctx))),
      ...(bodyModelName ? [`body: ${bodyModelName}`] : []),
      ...(usesUser || er || ifMatch ? [PY_REQUEST_PARAM] : []),
      "session: SessionDep",
    ].join(", ");
    // Call args stay in flat declared order: path params coerce from the route
    // token, body params read off `body.<snake>` before coercing.
    const bodyAttr = (p: ParamIR): string =>
      `body.${request ? pythonWireIdent(p.name) : DOMAIN_NAMES.python.binding(p.name)}`;
    const argExprs = effParams.map((p) => {
      if (source(p) === "path")
        return pyWireToDomain(DOMAIN_NAMES.python.binding(p.name), p.type, ctx);
      if (source(p) === "query") return pyWireToDomain(pythonWireIdent(p.name), p.type, ctx);
      const value = pyWireToDomain(bodyAttr(p), p.type, ctx);
      // A merge-patch field the body leaves out is `None`: the handler reads
      // `patched` for which keys were sent.
      if (!request?.patched) return value;
      const patchedValue = `(${value} if ${bodyAttr(p)} is not None else None)`;
      // A required field's command slot is non-optional: an absent key is never
      // read (the handler keeps the stored value), so the `None` is cast through.
      return p.type.kind === "optional"
        ? patchedValue
        : `${pyRef("typing", "cast")}(${renderPyType(p.type)}, ${patchedValue})`;
    });
    // The wire keys a merge patch carried; a route that carries every key
    // sends none.
    const patchedArg = request?.patched ? ["patched=frozenset(body.model_fields_set)"] : [];
    const versionArg = [
      ...(ifMatch ? ["expected_version=__expected"] : []),
      ...(patches ? patchedArg : []),
    ];
    const callArgs = [
      "session",
      ...argExprs,
      ...(usesUser ? ["current_user"] : []),
      ...versionArg,
    ].join(", ");

    // A record-dispatched handler is called through its `handle_<record>`,
    // the record built from the same bound fields.
    const rec = dispatchRecord(h, ctx);
    const callee = rec ? dispatchFnRef(ctx, h, rec.name) : handlerFnRef(h.name);
    const calleeArgs = rec
      ? [
          "session",
          `${recordClassRef(h, rec.name)}(${[
            ...effParams.map((p, i) => `${DOMAIN_NAMES.python.binding(p.name)}=${argExprs[i]}`),
            ...(patches ? patchedArg : []),
          ].join(", ")})`,
          ...(usesUser ? ["current_user"] : []),
          ...(ifMatch ? ["expected_version=__expected"] : []),
        ].join(", ")
      : callArgs;
    const method = r.method.toLowerCase();
    const path = snakePath(r.path);
    const opId = camelId(opHandler(h.name));
    // A query always returns; a command returns iff its body yields a value
    // (`returnValue`) OR — for an extern command — it declares a returnType.
    const hasReturn = !!qry || !!cmd?.returnValue || !!(cmd?.extern && cmd.returnType);
    const routeName = `${DOMAIN_NAMES.python.stem(h.name)}_route`;
    const ok = routeSuccess(api, r, h);
    const created =
      ok.body === "id-object" ? { status: ok.status, aggregate: ok.idOf! } : undefined;

    const responses = routedResponsesKwarg(
      hasReturn && !h.extern && !er ? routedResponseModel(h, ctx) : undefined,
      r,
      h,
      ctx,
      er ? entryErrorStatusesPy(er, ctx) : [],
      er && h.returnType?.kind === "union" ? { variants: h.returnType.variants, ctx } : undefined,
    );
    if (er) {
      routeBlocks.push(
        lines(
          `@router.${method}("${path}", operation_id="${opId}"${responses})`,
          `async def ${routeName}(${sig}) -> ${ANY}:`,
          usesUser ? PY_USER_BIND : null,
          ifMatch ? `    __expected = ${H.parse_if_match}(request)` : null,
          `    result = await ${callee}(${calleeArgs})`,
          ...entryErrorPyLines(er, ctx, "result", H.JSONResponse, "    "),
          `    return result`,
        ),
      );
    } else if (created) {
      // A result of type `X id` answers `{ "id": … }` on its route at the declared status, through
      // the aggregate's `Create<Agg>Response` the derived create also uses;
      // the handler function itself (the dispatch path) still returns the bare id.
      const createdModel = pyRef(vRoutes(created.aggregate), `Create${created.aggregate}Response`);
      routeBlocks.push(
        lines(
          `@router.${method}("${path}", status_code=${created.status}, response_model=${createdModel}, operation_id="${opId}"${responses})`,
          `async def ${routeName}(${sig}) -> dict[str, object]:`,
          usesUser ? PY_USER_BIND : null,
          ifMatch ? `    __expected = ${H.parse_if_match}(request)` : null,
          `    result = await ${callee}(${calleeArgs})`,
          `    return {"id": result}`,
        ),
      );
    } else if (hasReturn) {
      routeBlocks.push(
        lines(
          `@router.${method}("${path}", operation_id="${opId}"${responses})`,
          // `-> Any`, and the handler's value returned UNWRAPPED (M-T6.73).
          // This route used to answer `{"result": <value>}` where every other
          // backend answers the bare value — `POST /api/echo/hi` → `{"result":
          // "hi"}` against node's `"hi"`.  That is a runtime-VALUE divergence a
          // spec-vs-spec diff cannot see, and node is the wire oracle the
          // goldens are captured from.
          //
          // `Any` (not `dict[str, object]`) because FastAPI reads the return
          // annotation as the response_model and would then validate a scalar
          // against a mapping.  It also matches what node publishes for these
          // routes — `schema: z.unknown()` — so the two specs agree.
          `async def ${routeName}(${sig}) -> ${ANY}:`,
          usesUser ? PY_USER_BIND : null,
          ifMatch ? `    __expected = ${H.parse_if_match}(request)` : null,
          `    result = await ${callee}(${calleeArgs})`,
          `    return result`,
        ),
      );
    } else {
      routeBlocks.push(
        lines(
          `@router.${method}("${path}", status_code=204, operation_id="${opId}"${responses})`,
          `async def ${routeName}(${sig}) -> ${H.Response}:`,
          usesUser ? PY_USER_BIND : null,
          ifMatch ? `    __expected = ${H.parse_if_match}(request)` : null,
          `    await ${callee}(${calleeArgs})`,
          `    return ${H.Response}(status_code=204)`,
        ),
      );
    }
  }
  if (routeBlocks.length === 0) return false;

  const body = [...modelBlocks, ...routeBlocks].join("\n\n\n");
  const file = lines(
    `"""${api.name} explicit route bindings.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "",
    PY_SESSION_DEP,
    "",
    `router = ${H.APIRouter}()`,
    "",
    "",
    body,
    "",
  );
  out.set(apiFiles(api.name).routes, file);
  return true;
}

/** The projection a handler's declared return names (`P` or `P[]`), if any. */
function projectionReturnOf(h: Handler): { name: string; many: boolean } | undefined {
  const rt = h.returnType;
  const el = rt?.kind === "array" ? rt.element : rt;
  if (el?.kind !== "entity" || el.declKind !== "projection") return undefined;
  return { name: el.name, many: rt?.kind === "array" };
}
