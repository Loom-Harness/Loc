// ---------------------------------------------------------------------------
// Explicit application/transport layer → .NET Mediator emission
// (unfoldable-api-derivation.md, Layers 3-4; A1 slice).
//
// Reads the explicit `commandHandler` / `queryHandler` context members and the
// `route <METHOD> "<path>" -> <Ctx>.<Handler>` api bindings shipped in #1756 and
// emits them onto the SAME source-generated `martinothamar/Mediator` seam the
// backend already dispatches every endpoint through (`ICommandHandler` /
// `IQueryHandler`, `_mediator.Send(...)`; see emit/cqrs.ts + emit/api.ts):
//
//   commandHandler  → `<Name>Command(params) : ICommand<Ret>` + `<Name>Handler`
//   queryHandler    → `<Name>Query(params)   : IQuery<Ret>`   + `<Name>Handler`
//   route <M> <p>   → a ControllerBase action that builds the command/query and
//                     `_mediator.Send`s it.
//
// PARALLEL emitter (docs/decisions — the reuse fork): it reuses the workflow
// body renderer (`csWorkflowStmtTarget` + `renderExprWithCmdParams`, exported
// from workflow-emit.ts) but writes its own handler shell, so the shipped
// workflow emitter stays byte-identical.  The handler body renders the workflow
// statements, then `return <returnValue>` (the IR field #1793 added — the
// workflow stmt target has no return arm).
//
// Route param binding: a handler param bound by a `{token}` in the route path
// stays URL-bound (id → wire type coerced back with `new <Agg>Id`); every other
// param rides in one `[FromBody] <Handler>Body` request record (a domain-typed
// record emitted alongside the controller).  The command/query ctor args keep
// declared order — path coercions and `body.<Pascal>` reads interleaved.
//
// Record params (M-T5.10 handler-param rewrite): a `command`/`query` RECORD
// param (`cmd`/`query`) FLATTENS into its fields — the Mediator record + body
// carry the flat fields, byte-identical to the flat-param form — and the body's
// `cmd.<field>` rewrites to `command.<Field>` (the record ref → bare `command`).
// A path-param id stays a separate flat field.  A read now DECLARES a
// `<Agg>Response` return; `normalizeHandlerReturn` maps it back to the entity so
// the Mediator/`Handle` signature stays on the entity and the route projects it
// (single or `.Select(...).ToList()`) at the boundary.
// ---------------------------------------------------------------------------

import { dispatchedRecord } from "../../ir/plan/command-bus.js";
import { type HandlerHatch, type HatchHost, handlerHatch } from "../../ir/plan/handler-hatch.js";
import {
  bodyIsolation,
  handlerNeedsCurrentUser,
  handlerScope,
  observesOperations,
  reposNeeded,
  writesAudited,
} from "../../ir/plan/index.js";
import { pageMethodName } from "../../ir/plan/query-method.js";
import {
  handlerMergePatchRecords,
  requestSlotOf,
  routedRequestSlot,
} from "../../ir/plan/request-slot.js";
import { handlerConcurrency } from "../../ir/plan/route-concurrency.js";
import { resolveRoute, sentHandler } from "../../ir/plan/route-handler.js";
import { routeSuccess } from "../../ir/plan/route-success.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  ApiIR,
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  ExprIR,
  ParamIR,
  QueryHandlerIR,
  RouteIR,
  SystemIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../ir/types/wire-types.js";
import { operationNameOf } from "../../ir/util/declared-request.js";
import { domainServicesCalled } from "../../ir/util/domain-service-read-repos.js";
import { entryResult } from "../../ir/util/entry-result.js";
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
import { rewrite } from "../../util/emission-sink.js";
import { hatchStub } from "../../util/hatch.js";
import { plural, upperFirst } from "../../util/naming.js";
import { explicitRoutePath } from "../_api/explicit-route-mount.js";
import { HOOK_CONTRACT_NOTE } from "../_hatch-note.js";
import { spellMarkers } from "../_imports/symbol.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../_workflow/stmt-target.js";
import {
  createCommandArgs,
  createRequestFieldsOf,
  operationCommandArgs,
} from "./cqrs/controller.js";
import { renameCsBindings } from "./cs-names.js";
import { DotnetOutputMap } from "./cs-output.js";
import { CS_NAME, sortedCsUsings } from "./cs-symbols.js";
import {
  csIdValueClrType,
  projectEntityExpr,
  projectToResponse,
  wireToCommandArgument,
  wireType,
} from "./dto-mapping.js";
import { historyQueryName } from "./emit/audit-history.js";
import { csPagedQueryParams, dotnetFindAbsenceThrow } from "./emit/common.js";
import { ifMatchStaleCheckCs } from "./emit/version-check-cs.js";
import {
  entryControllerAnswer,
  entryErrorStatuses,
  entryErrorTestCs,
  entryResultCsLines,
  entryResultNs,
  entryUnionName,
  renderEntryUnionFile,
} from "./entry-result-emit.js";
import { csFindMethodName } from "./find-method-name.js";
import { csHandlerAnnouncer } from "./handler-history.js";
import {
  hatchCtxName,
  hatchRequestName,
  renderHatchContract,
  renderHatchHandlerClass,
} from "./hatch-wrapper.js";
import { ROLE_ROOT } from "./layout.js";
import { projectionReadsClass, projectionWireMethod } from "./projection-emit.js";
import {
  API_CLIENT_CLASS,
  collectCsExprUsings,
  renderCsExpr,
  renderCsType,
} from "./render-expr.js";
import { splitUnionSuccessTags } from "./union-records.js";
import { renderCreateValidator, renderOperationValidator } from "./validator-emit.js";
import { csProblemResponseAttr } from "./wire-policy-cs.js";
import {
  buildResourceClasses,
  csWorkflowStmtTarget,
  renderExprWithCmdParams,
  rewriteExprRefs,
  workflowInstanceReadsClass,
  workflowReadingServiceCallResolver,
} from "./workflow-emit.js";
import type { SentRecordResolver } from "./workflow-send-emit.js";

const INDENT = "        ";

/** The action-body local holding the mediator's answer.  Double-underscored so
 *  a query / path param named `result` (bound by the action signature) cannot
 *  redeclare it (CS0136). */
const RESULT_LOCAL = "__result";

/** The `<ns>.Domain.Common` types a routed action's emitted text can name. */
const DOMAIN_COMMON_TYPE_REF = /\b(?:Provenanced|ProvLineage|RequestContext|Paged|FileRef)\b/;

/** A routed action's declared responses: its success line, then the shared
 *  `routedErrorStatuses` set every backend publishes for the route, each as
 *  `application/problem+json` (`csProblemResponseAttr`). */
function routedResponseDecls(
  successDecl: string,
  r: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): string {
  const statuses = routedErrorStatuses(r, h, ctx);
  return [successDecl, ...statuses.map((s) => `    ${csProblemResponseAttr(s, "")}`)]
    .map((l) => `${l}\n`)
    .join("");
}

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The repos a handler body references (repo-let loads, `Repo.run` reads,
 *  deletes + exit-saves), keyed by
 *  repo name → aggregate name.  These become the handler's injected
 *  `I<Agg>Repository _<repo>` fields — matching the field naming the shared
 *  workflow stmt target emits (`_<repoLowerFirst>`).
 *
 *  Rides `walkWorkflowStmtsDeep` (wave-2 packet 2.3): the hand-rolled
 *  if/else-if chain this replaced re-derived the "which kinds nest further
 *  bodies" fact `walk.ts` already owns exhaustively, so a nested body of any
 *  kind (`for-each` / `if-let` / `match` arm) is reached. */
function collectRepos(h: Handler): Map<string, string> {
  return new Map(reposNeeded([h.statements], h.savesAtExit).map((r) => [r.repoName, r.aggName]));
}

/** The aggregate a handler is filed under (namespace + `using`).  The exit-save
 *  target for a command; the first loaded aggregate for a query. */
function primaryAgg(h: Handler): string | undefined {
  return h.savesAtExit[0]?.aggName ?? [...collectRepos(h).values()][0];
}

const repoField = (repoName: string): string =>
  `_${repoName.charAt(0).toLowerCase()}${repoName.slice(1)}`;

/** A handler's params flattened for the Mediator record / request body: a
 *  `command`/`query` RECORD param expands to its fields (so the record's fields
 *  become the flat Mediator/`[FromBody]` fields, byte-identical to the flat-param
 *  form); every other param (a path-bound id / scalar) passes through. */
function flatHandlerParams(h: Handler, ctx: EnrichedBoundedContextIR): ParamIR[] {
  const out: ParamIR[] = [];
  for (const p of h.params) {
    const rec = requestRecordFor(p.type, ctx);
    if (rec) for (const f of rec.fields) out.push({ name: f.name, type: f.type });
    else out.push({ name: p.name, type: p.type });
  }
  return out;
}

/** The record-param NAMES of a handler — the refs that rewrite to the bare
 *  Mediator `command` (their `.field` access lands on `command.Field`). */
function recordParamNames(h: Handler, ctx: EnrichedBoundedContextIR): Set<string> {
  return new Set(h.params.filter((p) => requestRecordFor(p.type, ctx)).map((p) => p.name));
}

/** A handler's INTERNAL return type — the domain entity it actually produces.
 *  A scaffolded read declares a `<Agg>Response` return, but the handler body
 *  still returns the entity and the transport layer projects it; so the Mediator
 *  record / `Handle` signature type on the entity (`normalizeHandlerReturn` maps
 *  `OrderResponse` → `Order`).  Passes an id / scalar / void return through. */
function internalReturnType(h: Handler, ctx: EnrichedBoundedContextIR): TypeIR | undefined {
  return normalizeHandlerReturn(h.returnType, ctx);
}

/** The aggregate a handler's return type resolves to, when it returns an
 *  entity (aggregate or part) — used to import the domain namespace so a
 *  `IQuery<Order>` / `ValueTask<Order>` signature resolves. Undefined for an
 *  id / scalar / void return. */
function returnEntityAgg(h: Handler, ctx: EnrichedBoundedContextIR): string | undefined {
  const ret = internalReturnType(h, ctx);
  if (!ret || ret.kind === "union") return undefined;
  const info = wireTypeInfo(ret, "response");
  if (info.refKind !== "entity") return undefined;
  const owning =
    ctx.aggregates.find((a) => a.name === info.base) ??
    ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base));
  return owning?.name;
}

/** Where a DSL-bodied handler's two files are filed.  A handler that touches an
 *  aggregate files under it (`Application/Orders/Commands/…`); one that touches
 *  NONE — a pure computation, or a body doing only resource I/O — has no home
 *  aggregate, so it takes the same neutral `Application/Handlers/` folder the
 *  extern handlers use.  (Before #2659 the aggregate-less handler was DROPPED
 *  here — `if (!primaryAgg(h)) continue` — so a declared handler and its route
 *  vanished from the .NET output while the other four backends emitted them.) */
function handlerHome(
  ns: string,
  agg: string | undefined,
  kind: "Command" | "Query",
): { dir: string; ns: string } {
  const folder = kind === "Command" ? "Commands" : "Queries";
  return agg
    ? {
        dir: `${ROLE_ROOT.Application}/${plural(agg)}/${folder}`,
        ns: `${ns}.${ROLE_ROOT.Application}.${plural(agg)}.${folder}`,
      }
    : { dir: `${ROLE_ROOT.Application}/Handlers`, ns: EXTERN_HANDLERS_NS(ns) };
}

/** Render a handler's `<Name>Command` / `<Name>Query` record. */
function renderRecord(
  h: Handler,
  ns: string,
  ctx: EnrichedBoundedContextIR,
  agg: string | undefined,
  kind: "Command" | "Query",
): string {
  const recName = `${DOMAIN_NAMES.csharp.type(h.name)}${kind}`;
  // The Mediator record FLATTENS a request record's fields (byte-identical to
  // the flat-param form); the internal return types on the entity, not its
  // `<Agg>Response` contract (the route projects at the boundary).
  const ret = internalReturnType(h, ctx);
  // A handler that applies a merge patch (RS-47) reads which keys the request
  // carried; a caller that sends every key (a workflow `send`) leaves it null.
  const patched = kind === "Command" && handlerMergePatchRecords(ctx, h).size > 0;
  const params = [
    ...flatHandlerParams(h, ctx).map(
      (p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.prop(p.name)}`,
    ),
    ...(patched ? ["IReadOnlySet<string>? PatchedKeys = null"] : []),
  ].join(", ");
  const retCs = ret ? handlerResultCs(h, ret, ns) : undefined;
  const iface =
    kind === "Command" ? (retCs ? `ICommand<${retCs}>` : "ICommand") : `IQuery<${retCs!}>`;
  // A record whose return type is an aggregate needs that aggregate's domain
  // namespace so `ICommand<Order>` / `IQuery<Order>` resolves.
  const retAgg = returnEntityAgg(h, ctx);
  const retUsing = retAgg ? `\nusing ${ns}.${ROLE_ROOT.Domain}.${plural(retAgg)};` : "";
  return `// Auto-generated.
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;${retUsing}

namespace ${handlerHome(ns, agg, kind).ns};

public sealed record ${recName}(${params}) : ${iface};
${recordBinding(h, ctx, kind, recName, retCs)}`;
}

/** The compile-time half of the bus entry a request record is: the record's
 *  handler class exists and handles it, or this does not compile (Mediator
 *  itself reports a record with no handler only when it is sent).  Empty for
 *  a handler no record is dispatched through. */
function recordBinding(
  h: Handler & { written?: string },
  ctx: EnrichedBoundedContextIR,
  kind: "Command" | "Query",
  recName: string,
  retCs: string | undefined,
): string {
  if (!dispatchedRecord(ctx, h.written ?? h.name)) return "";
  const handlerName = `${DOMAIN_NAMES.csharp.type(h.name)}Handler`;
  const iface = kind === "Command" ? "ICommandHandler" : "IQueryHandler";
  return `
file static class ${recName}HandlerCheck
{
    private static void Requires<THandler>() where THandler : ${iface}<${recName}, ${retCs ?? "Unit"}> { }

    private static void Check() => Requires<${handlerName}>();
}
`;
}

/** Render a handler class: injected repos, ctor, and a `Handle` that renders the
 *  body statements + exit-saves + `return <returnValue>`. */
function renderHandlerClass(
  h: Handler,
  ns: string,
  ctx: EnrichedBoundedContextIR,
  agg: string | undefined,
  kind: "Command" | "Query",
  /** resourceName → static helper class, so a resource-op in this handler body
   *  renders as `<Class>.<Resource>_<Verb>(...)`.  Empty when the deployable
   *  binds no adapter-backed resource — then a body containing one is a bug the
   *  renderer still reports loudly rather than dropping. */
  resourceClasses: Map<string, string> = new Map(),
  /** The deployable's persistence adapter is Dapper — a workflow instance read
   *  then takes the `NpgsqlDataSource` instead of the `AppDbContext`. */
  usingDapper = false,
): string {
  const recName = `${DOMAIN_NAMES.csharp.type(h.name)}${kind}`;
  const handlerName = `${DOMAIN_NAMES.csharp.type(h.name)}Handler`;
  const retType = internalReturnType(h, ctx);
  const ret = retType ? handlerResultCs(h, retType, ns) : "Unit";
  // An expected-failure result (`T or E`): one transaction, rolled back on an
  // error answer.
  const er = entryResult(h);
  // A command handler runs in one transaction (`bodyIsolation`),
  // so a failure part-way through — a row outside the write scope, a later
  // row's precondition — rolls back the rows it already changed.
  const writeScope = writeScopeContext(h.statements, ctx);
  const inTx = bodyIsolation(
    handlerScope(h, kind === "Command" ? "command" : "query"),
  ).holdsTransaction;
  const needsUow = er !== undefined || inTx;
  const iface =
    kind === "Command"
      ? `ICommandHandler<${recName}, ${ret}>`
      : `IQueryHandler<${recName}, ${ret}>`;

  const repos = collectRepos(h);
  // Domain services this body calls (domain-services.md rev. 4).  A READING
  // service is a DI'd `sealed class` holding its own repositories, so the
  // handler injects the SERVICE (not its repos) exactly as the orchestrating
  // workflow does; a PURE service is a static class, so only the `using` is
  // needed.  Both halves were missing: the reading call rendered as
  // `Registration.IsHolderFree(...)` — a static member the class does not have,
  // on a type with no `using` — and the pure call had no `using` either, so
  // `FeeQuote.ForAmount(...)` was CS0103 in a handler while the identical call
  // compiled in a workflow (ledger
  // `M-T5.14-reading-service-readport-not-threaded`).
  const calledServices = domainServicesCalled(h.statements, ctx.domainServices ?? [], [
    h.returnValue,
  ]);
  // A body that reads `currentUser` (a `requires` gate or an expression)
  // resolves the actor through the injected accessor, as the workflow and
  // paged-run handlers do.
  const usesUser = handlerNeedsCurrentUser(h, ctx);
  // An `emit` collects onto `__newEvents`, dispatched through the injected
  // dispatcher once the body (and any transaction) has succeeded — the
  // workflow handler's event sink.
  const hasEmit = workflowEmits(h.statements).length > 0;
  // A history read sends the derived history query through Mediator.
  let readsHistory = false;
  // A workflow instance read or a folded projection read calls the context's
  // static reads over the persistence handle.
  let readsInstances = false;
  for (const st of h.statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "history-let") readsHistory = true;
      if (n.kind === "instance-let" || n.kind === "projection-let") readsInstances = true;
    });
  const instanceDb = usingDapper
    ? "global::Npgsql.NpgsqlDataSource"
    : `global::${ns}.${ROLE_ROOT.Infrastructure}.Persistence.AppDbContext`;
  // A body that performs a domain operation announces it as a derived route
  // does, through the handler's logger and the operation counter.
  const audits = writesAudited(h.statements, ctx);
  const logs = observesOperations(h.statements) || audits;
  const fields = [
    ...[...repos].map(([repo, a]) => `    private readonly I${a}Repository ${repoField(repo)};`),
    ...calledServices.reading.map(
      (svc) =>
        `    private readonly ${DOMAIN_NAMES.csharp.type(svc)} _${DOMAIN_NAMES.csharp.stem(svc)};`,
    ),
    ...(usesUser ? ["    private readonly ICurrentUserAccessor _currentUser;"] : []),
    ...(audits ? ["    private readonly IAuditWriter _audit;"] : []),
    ...(logs ? [`    private readonly ILogger<${handlerName}> _log;`] : []),
    ...(needsUow
      ? [`    private readonly global::${ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork _unitOfWork;`]
      : []),
    ...(hasEmit ? ["    private readonly IDomainEventDispatcher _events;"] : []),
    ...(readsHistory ? ["    private readonly IMediator _mediator;"] : []),
    ...(readsInstances ? [`    private readonly ${instanceDb} _readDb;`] : []),
  ];
  const ctorParams = [
    ...[...repos].map(([repo, a]) => `I${a}Repository ${repoField(repo).slice(1)}`),
    ...calledServices.reading.map(
      (svc) => `${DOMAIN_NAMES.csharp.type(svc)} ${DOMAIN_NAMES.csharp.stem(svc)}`,
    ),
    ...(usesUser ? ["ICurrentUserAccessor currentUser"] : []),
    ...(audits ? ["IAuditWriter audit"] : []),
    ...(logs ? [`ILogger<${handlerName}> log`] : []),
    ...(needsUow ? [`global::${ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork unitOfWork`] : []),
    ...(hasEmit ? ["IDomainEventDispatcher events"] : []),
    ...(readsHistory ? ["IMediator mediator"] : []),
    ...(readsInstances ? [`${instanceDb} readDb`] : []),
  ].join(", ");
  const ctorAssigns = [
    ...[...repos].map(([repo]) => `${repoField(repo)} = ${repoField(repo).slice(1)}`),
    ...calledServices.reading.map(
      (svc) => `_${DOMAIN_NAMES.csharp.stem(svc)} = ${DOMAIN_NAMES.csharp.stem(svc)}`,
    ),
    ...(usesUser ? ["_currentUser = currentUser"] : []),
    ...(audits ? ["_audit = audit"] : []),
    ...(logs ? ["_log = log"] : []),
    ...(needsUow ? ["_unitOfWork = unitOfWork"] : []),
    ...(hasEmit ? ["_events = events"] : []),
    ...(readsHistory ? ["_mediator = mediator"] : []),
    ...(readsInstances ? ["_readDb = readDb"] : []),
  ].join("; ");
  const ctor =
    fields.length === 0
      ? `    public ${handlerName}() { }`
      : `    public ${handlerName}(${ctorParams})\n    {\n        ${ctorAssigns};\n    }`;

  // Flat (non-record) params rewrite to `command.<Pascal>`; a record param
  // rewrites to the bare `command` (its `.field` access lands on `command.Field`,
  // matching the flattened Mediator record).
  const records = recordParamNames(h, ctx);
  const flatNames = new Set(h.params.filter((p) => !records.has(p.name)).map((p) => p.name));
  const renderArg = (e: ExprIR): string =>
    renderExprWithCmdParams(
      e,
      flatNames,
      resourceClasses,
      workflowReadingServiceCallResolver(ctx),
      records,
    );
  // Guard every getById load with `?? throw` — a handler body always
  // dereferences its load (op-call target / return projection).
  // The write's `If-Match` precondition (`handlerConcurrency`): the client's tag
  // is compared with the loaded row's version right after the load.
  const cc = handlerConcurrency(ctx, h);
  // The snapshot's response types are spelled in full: a union carrier of the
  // same name lives in the aggregate's domain namespace.
  const announcer = csHandlerAnnouncer(ctx, h.savesAtExit, {
    ns,
    snapshot: (agg, expr) =>
      projectEntityExpr(expr, ctx.aggregates.find((a) => a.name === agg)!, ctx, {
        unmasked: true,
      }).replace(
        /\bnew (\w+Response)\(/g,
        `new global::${ns}.${ROLE_ROOT.Application}.${plural(agg)}.Responses.$1(`,
      ),
  });
  const stmtLines = renderWorkflowStmtChunks(
    h.statements,
    announcer.wrap(
      csWorkflowStmtTarget(
        ctx,
        renderArg,
        false,
        writeScope,
        (a) =>
          `global::${ns}.${ROLE_ROOT.Application}.${plural(a)}.Queries.${historyQueryName({ name: a })}`,
        workflowInstanceReadsClass(ctx, ns),
        projectionReadsClass(ctx, ns),
      ),
    ),
    INDENT,
  ).flatMap((chunk, i) =>
    cc?.readsIfMatch && i === cc.loadIndex
      ? [
          ...chunk,
          ...ifMatchStaleCheckCs(cc.aggregate.name, cc.loadedVar, usingDapper)
            .trimEnd()
            .split("\n"),
        ]
      : chunk,
  );
  const saveLines = h.savesAtExit.flatMap((s) => [
    `        await ${repoField(s.repoName)}.SaveAsync(${s.name}, cancellationToken);`,
    ...announcer.afterSave(s.name, "        "),
  ]);
  // A `Repo.run(…)` binding is the repository's `IReadOnlyList<T>`; the
  // handler's declared `T[]` is the Mediator record's `List<T>`, so returning
  // that binding as-is is CS0266.  Materialise it.
  const runBindings = new Set<string>();
  for (const s of h.statements) {
    walkWorkflowStmtsDeep(s, (st) => {
      if (st.kind === "repo-run") runBindings.add(st.name);
    });
  }
  const returnsRunList =
    retType?.kind === "array" &&
    h.returnValue?.kind === "ref" &&
    runBindings.has(h.returnValue.name);
  const projRet = projectionReturnOf(h);
  const projWire = projRet
    ? `${projectionReadsClass(ctx, ns)}.${projectionWireMethod({ name: projRet.name })}`
    : undefined;
  const returnLine =
    h.returnValue && projRet
      ? projRet.many
        ? `        return ${renderArg(h.returnValue)}.Select(${projWire}).ToList();`
        : `        return ${projWire}(${renderArg(h.returnValue)});`
      : h.returnValue
        ? `        return ${renderArg(h.returnValue)}${returnsRunList ? ".ToList()" : ""};`
        : "        return Unit.Value;";
  const userLines = [
    ...(usesUser ? ["        var currentUser = _currentUser.User;"] : []),
    ...(hasEmit ? ["        var __newEvents = new List<IDomainEvent>();"] : []),
  ];
  const dispatchLines = hasEmit
    ? [
        "        foreach (var ev in __newEvents)",
        "            await _events.DispatchAsync(ev, cancellationToken);",
      ]
    : [];
  const body =
    er && retType?.kind === "union"
      ? [
          ...userLines,
          `        ${ret} handlerResult = default!;`,
          "        using var __deferral = DomainEventDeferral.Begin();",
          "        await using var tx = await _unitOfWork.BeginTransactionAsync(cancellationToken);",
          "        try",
          "        {",
          ...[
            ...stmtLines,
            ...saveLines,
            ...entryResultCsLines(
              er,
              retType,
              renderArg,
              ctx,
              ns,
              INDENT,
              "handlerResult",
              "state",
              (agg) => {
                const repo = [...repos].find(([, a]) => a === agg)?.[0];
                return repo ? repoField(repo) : undefined;
              },
            ),
          ].map((l) => `    ${l}`),
          `            if (${entryErrorTestCs(er, retType, ns, "handlerResult")}) await tx.RollbackAsync(cancellationToken);`,
          "            else await tx.CommitAsync(cancellationToken);",
          "        }",
          "        catch",
          "        {",
          "            await tx.RollbackAsync(cancellationToken);",
          "            throw;",
          "        }",
          // A rolled-back command announces nothing: the deferral is disposed
          // unflushed.
          `        if (${entryErrorTestCs(er, retType, ns, "handlerResult")}) return handlerResult;`,
          "        await __deferral.FlushAsync(cancellationToken);",
          ...dispatchLines,
          "        return handlerResult;",
        ].join("\n")
      : inTx
        ? [
            ...userLines,
            // The answer is read where the body's locals are in scope — inside
            // the transaction — and returned after the commit and the drain.
            ...(h.returnValue ? [`        ${ret} handlerResult = default!;`] : []),
            "        using var __deferral = DomainEventDeferral.Begin();",
            "        await using var tx = await _unitOfWork.BeginTransactionAsync(cancellationToken);",
            "        try",
            "        {",
            ...[
              ...stmtLines,
              ...saveLines,
              ...(h.returnValue ? [returnLine.replace(/^(\s*)return /, "$1handlerResult = ")] : []),
            ].map((l) => `    ${l}`),
            "            await tx.CommitAsync(cancellationToken);",
            "        }",
            "        catch",
            "        {",
            "            await tx.RollbackAsync(cancellationToken);",
            "            throw;",
            "        }",
            "        await __deferral.FlushAsync(cancellationToken);",
            ...dispatchLines,
            h.returnValue ? "        return handlerResult;" : returnLine,
          ].join("\n")
        : [...userLines, ...stmtLines, ...saveLines, ...dispatchLines, returnLine].join("\n");

  // The `Handle` signature (`ValueTask<Order>`) needs the return aggregate's
  // domain namespace too — usually the same as the loaded one, but not always.
  const retAgg = returnEntityAgg(h, ctx);
  // An aggregate-less handler (no repo, no entity return) names no domain
  // aggregate at all — the leading newline rides WITH each using so the header
  // does not grow a stray blank line when the set is empty.
  const aggUsings = [
    ...new Set([...repos.values(), ...(agg ? [agg] : []), ...(retAgg ? [retAgg] : [])]),
  ]
    .map((a) => `\nusing ${ns}.${ROLE_ROOT.Domain}.${plural(a)};`)
    .join("");
  // `<ns>.Resources` — needed iff the RENDERED body actually names one of the
  // static helper classes (a resource-op) or the typed api client.  Scanned off
  // the emitted text rather than the IR so an unreferenced using can't slip
  // through and trip CS8019 under `/warnaserror`.
  const resourceUsing = [...new Set([...resourceClasses.values()]), API_CLIENT_CLASS].some((cls) =>
    new RegExp(`\\b${cls}\\.`).test(body),
  )
    ? `\nusing ${ns}.Resources;`
    : "";
  // One `using` covers every domain service — reading (injected) and pure
  // (static) alike share `<ns>.Domain.Services`.  Emitted only when the body
  // names one, so CS8019 (`/warnaserror`) cannot fire on an unused directive.
  // The body also runs the gates of the operations it calls, and a gate may
  // call a service the handler's own statements never name.
  const gateNamesService = (ctx.domainServices ?? []).some((svc) =>
    new RegExp(`\\b${DOMAIN_NAMES.csharp.type(svc.name)}\\.`).test(body),
  );
  const serviceUsing =
    calledServices.reading.length + calledServices.pure.length > 0 || gateNamesService
      ? `\nusing ${ns}.${ROLE_ROOT.Domain}.Services;`
      : "";
  const authUsing = usesUser ? `\nusing ${ns}.Auth;` : "";
  // An audit row names `AuditRecord` (persistence) and the writer that stages
  // it (application).
  const auditUsing = audits
    ? `\nusing ${ns}.${ROLE_ROOT.Application}.Common;\nusing ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`
    : "";
  const logUsing = logs ? `\nusing Microsoft.Extensions.Logging;${auditUsing}` : "";
  const emitUsings = hasEmit
    ? `\nusing System.Collections.Generic;\nusing ${ns}.${ROLE_ROOT.Domain}.Events;`
    : "";

  const source = `// Auto-generated.
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;${serviceUsing}${resourceUsing}${aggUsings}${authUsing}${emitUsings}${logUsing}

namespace ${handlerHome(ns, agg, kind).ns};

public sealed class ${handlerName} : ${iface}
{
${fields.join("\n")}
${ctor}

    public async ValueTask<${ret}> Handle(${recName} command, CancellationToken cancellationToken)
    {
${body}
    }
}
`;
  return kind === "Query" ? renameCsBindings(source, { command: "__query" }) : source;
}

/** Recover the synthesized `repo-run` statement of a paged-run queryHandler
 *  (`queryHandler H(...): <Agg> paged { let r = Repo.run(<Criterion>(args));
 *  return r }`) — carrying the repo/aggregate + the paged FIND method name
 *  (`retrievalName` = `findAllBy<Criterion>`) + the criterion args. */
function pagedRunStmt(h: Handler, ctx: EnrichedBoundedContextIR): PagedRunStmt {
  const run = requirePagedRunStmt(h, ctx.name);
  return run;
}

/** The Mediator `<Name>Query` record for a paged-run queryHandler:
 *  `IQuery<Paged<Agg>Response>`, its criterion params joined by the
 *  page/pageSize/sort/dir controls. */
function renderPagedQueryRecord(
  h: Handler,
  ns: string,
  ctx: EnrichedBoundedContextIR,
  agg: string,
): string {
  const params = [
    ...flatHandlerParams(h, ctx).map(
      (p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.prop(p.name)}`,
    ),
    "int Page",
    "int PageSize",
    "string Sort",
    "string Dir",
  ].join(", ");
  return `// Auto-generated.
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
using ${ns}.${ROLE_ROOT.Application}.${plural(agg)}.Responses;

namespace ${ns}.${ROLE_ROOT.Application}.${plural(agg)}.Queries;

public sealed record ${DOMAIN_NAMES.csharp.type(h.name)}Query(${params}) : IQuery<Paged<${agg}Response>>;
`;
}

/** The Mediator handler for a paged-run queryHandler: injects the aggregate's
 *  repository, calls the synthesized paged FIND method (returning the domain
 *  `Paged<Agg>`), and re-wraps as `Paged<Agg>Response` with items projected via
 *  the shared `<Agg>Response` factory.  Reuses the #1904 paged repo method. */
function renderPagedQueryHandlerClass(
  h: Handler,
  ns: string,
  ctx: EnrichedBoundedContextIR,
  agg: string,
): string {
  const run = pagedRunStmt(h, ctx);
  const aggIR = ctx.aggregates.find((a) => a.name === agg)!;
  const field = repoField(run.repoName);
  // The Query record carries a `query` record param's fields flattened, so the
  // record ref rewrites to the bare `query` and its `.field` access lands on
  // `query.Field`; a flat param reads `query.<Param>`.
  const records = recordParamNames(h, ctx);
  const flatNames = new Set(h.params.filter((p) => !records.has(p.name)).map((p) => p.name));
  const queryRef = (n: string): string | undefined =>
    flatNames.has(n) ? `query.${DOMAIN_NAMES.csharp.prop(n)}` : undefined;
  const critArgs = pagedRunArgs(run).map((a) =>
    renderCsExpr(
      rewriteExprRefs(a, (r) =>
        r.refKind === "param" && records.has(r.name)
          ? { ...r, name: "query", refKind: "let" }
          : undefined,
      ),
      { thisName: "this", paramExpr: queryRef },
    ),
  );
  const callArgs = [...critArgs, "query.Page", "query.PageSize", "query.Sort", "query.Dir"].join(
    ", ",
  );
  // The handler's `requires` gates (`pagedHandler(requires:)` splices one) —
  // a ForbiddenException (→ 403) before the read; a gate reading `currentUser`
  // resolves the actor through the injected accessor.
  const gates = pagedRunGates(h);
  const usesUser = pagedRunGatesUseCurrentUser(h);
  const gateCtx = { thisName: "this", paramExpr: queryRef };
  const extraUsings = new Set<string>();
  for (const g of gates) collectCsExprUsings(g.expr, extraUsings, ns);
  if (usesUser) extraUsings.add(`${ns}.Auth`);
  extraUsings.delete(`${ns}.${ROLE_ROOT.Domain}.Common`);
  const gateLines = [
    ...(usesUser ? ["        var currentUser = _currentUser.User;"] : []),
    ...gates.map(
      (g) =>
        `        if (!(${renderCsExpr(g.expr, gateCtx)})) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(`Forbidden: ${g.source}`)});`,
    ),
  ];
  const repoParam = `I${agg}Repository ${field.slice(1)}`;
  const ctor = usesUser
    ? [
        "    private readonly ICurrentUserAccessor _currentUser;",
        `    public ${DOMAIN_NAMES.csharp.type(h.name)}Handler(${repoParam}, ICurrentUserAccessor currentUser)`,
        "    {",
        `        ${field} = ${field.slice(1)};`,
        "        _currentUser = currentUser;",
        "    }",
      ].join("\n")
    : `    public ${DOMAIN_NAMES.csharp.type(h.name)}Handler(${repoParam}) => ${field} = ${field.slice(1)};`;
  const extraUsingLines = [...extraUsings]
    .sort()
    .map((u) => `using ${u};\n`)
    .join("");
  return `// Auto-generated.
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.${plural(agg)};
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
using ${ns}.${ROLE_ROOT.Application}.${plural(agg)}.Responses;
${extraUsingLines}
namespace ${ns}.${ROLE_ROOT.Application}.${plural(agg)}.Queries;

public sealed class ${DOMAIN_NAMES.csharp.type(h.name)}Handler : IQueryHandler<${DOMAIN_NAMES.csharp.type(h.name)}Query, Paged<${agg}Response>>
{
    private readonly I${agg}Repository ${field};
${ctor}

    public async ValueTask<Paged<${agg}Response>> Handle(${DOMAIN_NAMES.csharp.type(h.name)}Query query, CancellationToken cancellationToken)
    {
${gateLines.map((l) => `${l}\n`).join("")}        var __page = await ${field}.${csFindMethodName(pageMethodName(ctx, agg, pagedRunFindName(run)))}(${callArgs}, cancellationToken);
        return new Paged<${agg}Response>(__page.Items.Select(d => ${projectEntityExpr("d", aggIR, ctx)}).ToList(), __page.Page, __page.PageSize, __page.Total, __page.TotalPages);
    }
}
`;
}

// --- Extern handler (bodyless) — port + [ExternHandler] scaffold-once impl --
// An `extern` handler has no DSL body and no home aggregate: its Mediator
// command/query + route wire up as usual, but the Mediator handler delegates to
// a ctor-injected `I<Name>Handler` port the user's scaffold-once
// `<Name>ExternHandler` supplies.  The impl carries `[ExternHandler]`, so the
// existing Scrutor scan + startup verify in `Program.cs` register it and fail
// fast when it's missing.  All four files live under a neutral
// `Application/Handlers/` folder (no aggregate to file them under).

const EXTERN_HANDLERS_NS = (ns: string): string => `${ns}.${ROLE_ROOT.Application}.Handlers`;

/** The port method's C# param list: the request, the context, and the
 *  cancellation token. */
function externPortParams(h: Handler): string {
  return `${hatchRequestName(h)} request, ${hatchCtxName(h)} ctx, CancellationToken cancellationToken`;
}

/** The `<Name>Command` / `<Name>Query` Mediator record for an extern handler:
 *  the flat request fields a bodied handler's record carries, plus the
 *  compile-time bus binding when the record is dispatched. */
function renderExternRecord(
  h: Handler,
  ns: string,
  ctx: EnrichedBoundedContextIR,
  kind: "Command" | "Query",
): string {
  const recName = `${DOMAIN_NAMES.csharp.type(h.name)}${kind}`;
  const params = flatHandlerParams(h, ctx)
    .map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.prop(p.name)}`)
    .join(", ");
  const retCs = h.returnType ? renderCsType(h.returnType) : undefined;
  const iface =
    kind === "Command" ? (retCs ? `ICommand<${retCs}>` : "ICommand") : `IQuery<${retCs!}>`;
  return `// Auto-generated.
using Mediator;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;

namespace ${EXTERN_HANDLERS_NS(ns)};

public sealed record ${recName}(${params}) : ${iface};
${recordBinding(h, ctx, kind, recName, retCs)}`;
}

/** The generated `I<Name>Handler` port the user impl satisfies, with the
 *  request, repositories and context types its one method takes. */
function renderExternPort(
  h: Handler,
  hatch: HandlerHatch,
  ns: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const ret = h.returnType ? `ValueTask<${renderCsType(h.returnType)}>` : "ValueTask";
  const aggUsings = [...new Set(hatch.ctx.repositories.map((r) => r.aggName))]
    .map((a) => `\nusing ${ns}.${ROLE_ROOT.Domain}.${plural(a)};`)
    .join("");
  return `// Auto-generated.
using System;
using System.Threading;
using System.Threading.Tasks;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;${aggUsings}${hatch.ctx.principal ? `\nusing ${ns}.Auth;` : ""}

namespace ${EXTERN_HANDLERS_NS(ns)};

${renderHatchContract(h, hatch, flatHandlerParams(h, ctx))}

/// <summary>Extern-handler contract for ${DOMAIN_NAMES.csharp.type(h.name)} — the hand-written body,
/// called as <c>(request, ctx)</c> inside the generated wrapper.  Implemented by the
/// scaffold-once, user-owned [ExternHandler] class ${DOMAIN_NAMES.csharp.type(h.name)}ExternHandler
/// (regeneration never overwrites it).
/// ${HOOK_CONTRACT_NOTE}</summary>
public interface I${DOMAIN_NAMES.csharp.type(h.name)}Handler
{
    ${ret} Handle(${externPortParams(h)});
}
`;
}

/** The scaffold-once user impl — `[ExternHandler] : I<Name>Handler` — that
 *  throws `ExternNotImplementedException` (answered 501) until filled in (marker on line 1 → CLI writer preserves it). */
function renderExternImpl(
  h: Handler,
  ns: string,
  kindLabel: "commandHandler" | "queryHandler",
): string {
  const ret = h.returnType ? `ValueTask<${renderCsType(h.returnType)}>` : "ValueTask";
  const msg = `extern ${kindLabel} '${DOMAIN_NAMES.csharp.type(h.name)}' is not implemented — fill in Application/Handlers/${DOMAIN_NAMES.csharp.type(h.name)}ExternHandler.cs`;
  return `// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it, so your implementation survives.
// Replace the \`throw\` with the extern handler's real logic.
using System;
using System.Threading;
using System.Threading.Tasks;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;

namespace ${EXTERN_HANDLERS_NS(ns)};

[ExternHandler]
public sealed class ${DOMAIN_NAMES.csharp.type(h.name)}ExternHandler : I${DOMAIN_NAMES.csharp.type(h.name)}Handler
{
    public ${ret} Handle(${externPortParams(h)})
        => throw new ExternNotImplementedException(${JSON.stringify(msg)});
}
`;
}

/** Emit the four `Application/Handlers/` files for an extern handler. */
function emitExternHandler(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  kind: "Command" | "Query",
  out: Map<string, string>,
  host: HatchHost | undefined,
): void {
  const hatch = handlerHatch(h, ctx, host)!;
  const name = DOMAIN_NAMES.csharp.type(h.name);
  const params = flatHandlerParams(h, ctx);
  // The gates render against the Mediator `command`, as a bodied handler's do.
  const records = recordParamNames(h, ctx);
  const flatNames = new Set(h.params.filter((p) => !records.has(p.name)).map((p) => p.name));
  const renderArg = (e: ExprIR): string =>
    renderExprWithCmdParams(
      e,
      flatNames,
      new Map(),
      workflowReadingServiceCallResolver(ctx),
      records,
    );
  out.set(
    `${ROLE_ROOT.Application}/Handlers/${name}${kind}.cs`,
    renderExternRecord(h, ns, ctx, kind),
  );
  out.set(
    `${ROLE_ROOT.Application}/Handlers/I${name}Handler.cs`,
    renderExternPort(h, hatch, ns, ctx),
  );
  out.set(
    `${ROLE_ROOT.Application}/Handlers/${name}Handler.cs`,
    renderHatchHandlerClass(h, hatch, ctx, { ns, params, renderArg }, kind, EXTERN_HANDLERS_NS(ns)),
  );
  out.set(
    `${ROLE_ROOT.Application}/Handlers/${name}ExternHandler.cs`,
    hatchStub(
      renderExternImpl(h, ns, hatch.role === "query" ? "queryHandler" : "commandHandler"),
      `${ctx.name}.${h.name}`,
    ),
  );
}

/** Emit `<Name>Command`/`<Name>Query` records + handlers for every explicit
 *  handler in a context.  A no-op for a context with none. */
export function emitExplicitHandlers(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
  /** The composed system, for the resource-op → helper-class routing a handler
   *  body needs.  Absent ⇒ no resources are bound, and the output stays
   *  byte-identical. */
  sys?: SystemIR,
  usingDapper = false,
  /** The hosting deployable: decides whether a hand-written handler's `ctx`
   *  carries the caller. */
  host?: HatchHost,
): void {
  const resourceClasses = buildResourceClasses(sys);
  for (const h of ctx.commandHandlers ?? []) {
    if (h.extern) {
      emitExternHandler(h, ctx, ns, "Command", out, host);
      continue;
    }
    emitEntryUnion(h, ctx, ns, out);
    const agg = primaryAgg(h);
    const slice = handlerSlice(h, ctx, ns, "Command", out);
    supersede(out, slice.record, renderRecord(slice.typed, ns, ctx, agg, "Command"));
    supersede(
      out,
      slice.handler,
      renderHandlerClass(slice.typed, ns, ctx, agg, "Command", resourceClasses, usingDapper),
    );
    emitRequestValidator(h, slice.typed, ctx, ns, out);
  }
  for (const h of ctx.queryHandlers ?? []) {
    if (h.extern) {
      emitExternHandler(h, ctx, ns, "Query", out, host);
      continue;
    }
    const slice = handlerSlice(h, ctx, ns, "Query", out);
    // paged-run queryHandler: a dedicated Query + Handler over the synthesized
    // paged FIND (the generic `paged` carrier can't flow through the Mediator
    // record's `IQuery<renderCsType(...)>` return).
    if (h.returnType && pagedReturn(h.returnType)) {
      const pagedAgg = pagedRunStmt(h, ctx).aggName;
      supersede(out, slice.record, renderPagedQueryRecord(slice.typed, ns, ctx, pagedAgg));
      supersede(out, slice.handler, renderPagedQueryHandlerClass(slice.typed, ns, ctx, pagedAgg));
      continue;
    }
    emitEntryUnion(h, ctx, ns, out);
    const agg = primaryAgg(h);
    supersede(out, slice.record, renderRecord(slice.typed, ns, ctx, agg, "Query"));
    supersede(
      out,
      slice.handler,
      renderHandlerClass(slice.typed, ns, ctx, agg, "Query", resourceClasses, usingDapper),
    );
  }
}

/** The FluentValidation rules of the derived request a handler's record
 *  stands for: the aggregate's boundary rules over the request's fields, run
 *  by the Mediator pipeline on the handler's command exactly as on the derived
 *  route's.  A command that carries the derived command's own name already has
 *  its validator. */
function emitRequestValidator(
  h: Handler,
  typed: Handler,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
): void {
  if (h.params.length !== 1) return;
  const rec = requestRecordFor(h.params[0]!.type, ctx);
  const slot = rec ? requestSlotOf(ctx, rec) : undefined;
  if (!rec || !slot) return;
  const command = `${DOMAIN_NAMES.csharp.type(typed.name)}Command`;
  const path = `${ROLE_ROOT.Application}/${plural(slot.aggregate.name)}/Commands/${command}Validator.cs`;
  if (out.has(path)) return;
  const patched = handlerMergePatchRecords(ctx, h).has(rec.name);
  const validator =
    slot.kind === "create"
      ? renderCreateValidator(slot.aggregate, ns, command)
      : renderOperationValidator(
          slot.aggregate,
          slot.operation!,
          ns,
          command,
          patched ? "optional" : false,
        );
  if (validator.content) out.set(path, validator.content);
}

/** The request a workflow `send` of `<context>.<record>` constructs: the
 *  record's one handler, its Mediator request type and the constructor's
 *  parameters.  Undefined for a record no handler catches, or one a workflow
 *  `create` catches (it has no request type of its own). */
export function sentRecordResolver(
  contexts: readonly EnrichedBoundedContextIR[],
  ns: string,
  out: ReadonlyMap<string, string>,
): SentRecordResolver {
  return (context, record) => {
    const ctx = contexts.find((c) => c.name === context);
    const routed = ctx && sentHandler(ctx, record);
    if (!ctx || !routed) return undefined;
    const kind = routed.kind === "command" ? "Command" : "Query";
    const h: Handler = routed.handler;
    const fields = ctx.payloads.find((p) => p.name === record)?.fields ?? [];
    const params = flatHandlerParams(h, ctx);
    if (h.extern) {
      return {
        type: `global::${EXTERN_HANDLERS_NS(ns)}.${DOMAIN_NAMES.csharp.type(h.name)}${kind}`,
        params,
        fields,
      };
    }
    const slice = handlerSlice(h, ctx, ns, kind, out);
    const paged = kind === "Query" && h.returnType !== undefined && pagedReturn(h.returnType);
    const home = paged
      ? `${ns}.${ROLE_ROOT.Application}.${plural(pagedRunStmt(h, ctx).aggName)}.Queries`
      : handlerHome(ns, primaryAgg(h), kind).ns;
    return {
      type: `global::${home}.${DOMAIN_NAMES.csharp.type(slice.typed.name)}${kind}`,
      params,
      fields,
    };
  };
}

/** Where a (non-extern) handler's record + handler class live, and the
 *  handler as its C# types are named (`typed.name` is the type stem).
 *
 *  The stem is the handler's own name, so `commandHandler CreateOrder` lands
 *  on the path of the aggregate's auto `create` slice
 *  (`Application/Orders/Commands/CreateOrderCommand.cs`) and supersedes it —
 *  the auto controller's `new CreateOrderCommand(...)` binds either record,
 *  since the two take the same parameter types and answer the same result.  A
 *  handler whose record does NOT stand in for the auto slice on that path —
 *  `queryHandler All(): Order[]` against the paged list's
 *  `AllQuery(int Page, int PageSize, string Sort, string Dir)`, or
 *  `queryHandler GetOrderById(orderId: Order id): Order` against the by-id
 *  read's `IQuery<OrderResponse?>` — would leave the auto controller sending a
 *  record that no longer exists (CS1729), so its types take the `<Name>Entry`
 *  stem and both slices stand.
 *
 *  An operation's handler named by the operation alone (`AddLine`) would land on
 *  the operation's own slice and replace the handler the auto controller sends
 *  to, so its stem is `<Name><Agg>`.
 *
 *  Pure over `out`: the controller emitter asks again after the handlers are
 *  written and gets the same answer — the path then holds this handler's own
 *  record (superseded) or the auto slice's (escaped). */
function handlerSlice(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  kind: "Command" | "Query",
  out: ReadonlyMap<string, string>,
): { record: string; handler: string; typed: Handler } {
  const paged = kind === "Query" && h.returnType !== undefined && pagedReturn(h.returnType);
  const home = paged
    ? `${ROLE_ROOT.Application}/${plural(pagedRunStmt(h, ctx).aggName)}/Queries`
    : handlerHome(ns, primaryAgg(h), kind).dir;
  const render = (named: Handler): string =>
    paged
      ? renderPagedQueryRecord(named, ns, ctx, pagedRunStmt(h, ctx).aggName)
      : renderRecord(named, ns, ctx, primaryAgg(h), kind);
  const existing = out.get(`${home}/${DOMAIN_NAMES.csharp.type(h.name)}${kind}.cs`);
  const shape = existing === undefined ? undefined : recordShape(existing);
  const standsIn =
    existing === undefined ||
    (shape !== undefined && shape === recordShape(finalizedLike(out, render(h))));
  const own = shortOperationAggregate(h, ctx);
  const name = own !== undefined ? `${h.name}${own}` : standsIn ? h.name : `${h.name}Entry`;
  return {
    record: `${home}/${DOMAIN_NAMES.csharp.type(name)}${kind}.cs`,
    handler: `${home}/${DOMAIN_NAMES.csharp.type(name)}Handler.cs`,
    typed: name === h.name ? h : { ...h, name, ...(own !== undefined ? { written: h.name } : {}) },
  };
}

/** The aggregate whose operation `h` is named by alone, or undefined. */
function shortOperationAggregate(h: Handler, ctx: EnrichedBoundedContextIR): string | undefined {
  const agg = ctx.aggregates.find((a) => a.name === primaryAgg(h));
  const op = agg?.operations.find((o) => upperFirst(o.name) === h.name);
  if (!agg || !op || operationNameOf(ctx.payloads, agg, op.name) !== h.name) return undefined;
  return agg.name;
}

/** `text` spelled the way `out` finalizes a unit — so a rendered record
 *  compares with one already written, whose markers `out` has spelled. */
function finalizedLike(out: ReadonlyMap<string, string>, text: string): string {
  return out instanceof DotnetOutputMap ? out.finalized("<record>.cs", text) : spellMarkers(text);
}

/** A Mediator record's positional parameter TYPES and the interface it
 *  implements — what decides whether one record can stand in for another
 *  under `new <Name>(…)`.  `undefined` for a file holding no such record. */
function recordShape(file: string): string | undefined {
  const m = /public sealed record \w+\(([^)]*)\)\s*:\s*([^;{]+)/.exec(file);
  if (!m) return undefined;
  const types: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of `${m[1]!},`) {
    if (ch === "<") depth++;
    else if (ch === ">") depth--;
    if (ch === "," && depth === 0) {
      const param = cur.trim();
      if (param) types.push(param.slice(0, param.lastIndexOf(" ")));
      cur = "";
    } else cur += ch;
  }
  return `${types.join(",")}:${m[2]!.trim()}`;
}

/** An expected-failure handler's wire union (`Application.EntryResults`). */
function emitEntryUnion(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
): void {
  if (h.returnType?.kind !== "union" || !entryResult(h)) return;
  const f = renderEntryUnionFile(h.returnType, ctx, ns);
  if (!out.has(f.path)) out.set(f.path, f.content);
}

/** The C# type a handler answers: the entry-result union for `T or E`, else
 *  the domain type. */
function handlerResultCs(h: Handler, t: TypeIR, ns: string): string {
  // A projection return goes out as the projection's Response record.
  const pr = projectionReturnOf(h);
  if (pr) {
    const resp = `global::${ns}.${ROLE_ROOT.Application}.Workflows.${DOMAIN_NAMES.csharp.type(pr.name)}Response`;
    return pr.many ? `List<${resp}>` : resp;
  }
  // A record the handler builds renders as an anonymous object.
  if (returnsBuiltRecord(t)) return "object";
  return t.kind === "union" && entryResult(h)
    ? `global::${entryResultNs(ns)}.${entryUnionName(t)}`
    : renderCsType(t);
}

/** Write an explicit handler's record / handler class, REPLACING the auto-CQRS
 *  slice of the same name when there is one.  A `commandHandler CreateOrder`
 *  (hand-written, or synthesised by `with handlers`) lands on exactly
 *  the path the aggregate's auto `create` slice already wrote
 *  (`Application/Orders/Commands/CreateOrderCommand.cs`), and the declared
 *  application layer is the authoritative one — so this is a deliberate
 *  supersede, spelled through the write-once sink's `rewrite`, not a silent
 *  clobber.  The two records are positional-compatible (same field order), so
 *  the auto controller's `new CreateOrderCommand(...)` binds either. */
function supersede(out: Map<string, string>, path: string, content: string): void {
  rewrite(out, path, content);
}

/** A PATH-bound handler param: the wire-typed action parameter + the
 *  domain-coerced command argument.  id → `Guid`/`long`/`string` route token
 *  wrapped in `new <Agg>Id`; scalar → direct. */
function pathActionParam(p: ParamIR): { actionParam: string; commandArg: string } {
  const t: TypeIR = p.type;
  const n = DOMAIN_NAMES.csharp.binding(p.name);
  if (t.kind === "id") {
    // The SHARED derivation (`csIdValueClrType`), not a local switch: the copy
    // that used to live here mapped `int` to `long`, so an `int`-keyed
    // aggregate bound a `long` route token and handed it to a ctor taking
    // `int` — CS1503 (G2667-D4).  Latent only because ids are guid by default.
    const wire = csIdValueClrType();
    return {
      actionParam: `${wire} ${n}`,
      commandArg: `new ${t.targetName}Id(${n})`,
    };
  }
  return { actionParam: `${renderCsType(t)} ${n}`, commandArg: n };
}

/** A `[FromQuery]` criterion param of a paged-run queryHandler: id → wire type
 *  coerced with `new <Agg>Id(...)`; scalar → the rendered domain type verbatim.
 *  Shared with the query-time-projection controller, whose parameters bind from
 *  the query string in exactly this shape. */
export function queryActionParam(
  p: ParamIR,
  opts: {
    bindRequired?: boolean;
    /** The routed-handler context: a `money` param then binds as the wire
     *  STRING and parses through the RS-42 grammar guard, so `"12,50"` answers
     *  the shared 422 instead of reading as 1250 through `decimal` binding. */
    wire?: { ns: string; ctx: EnrichedBoundedContextIR };
  } = {},
): { actionParam: string; commandArg: string } {
  const t: TypeIR = p.type;
  const n = DOMAIN_NAMES.csharp.binding(p.name);
  // A required param of a routed handler binds required, so Swashbuckle
  // publishes `required: true` as node / phoenix do: a non-nullable reference
  // type alone reads as optional.  Fully qualified to avoid an unused `using`
  // under /warnaserror.
  const bind =
    opts.bindRequired && t.kind !== "optional"
      ? "[Microsoft.AspNetCore.Mvc.ModelBinding.BindRequired] "
      : "";
  if (t.kind === "id") {
    // Same shared derivation as `pathActionParam` — see the note there.
    const wire = csIdValueClrType();
    return {
      actionParam: `[FromQuery] ${bind}${wire} ${n}`,
      commandArg: `new ${t.targetName}Id(${n})`,
    };
  }
  if (opts.wire && wireTypeInfo(t, "request").primitive === "money") {
    return {
      actionParam: `[FromQuery] ${bind}${wireType(t, opts.wire.ctx, "request")} ${n}`,
      commandArg: wireToCommandArgument(n, t, opts.wire.ctx, {
        ns: opts.wire.ns,
        pointer: `/${p.name}`,
      }),
    };
  }
  return { actionParam: `[FromQuery] ${bind}${renderCsType(t)} ${n}`, commandArg: n };
}

const HTTP_ATTR: Record<string, string> = {
  GET: "HttpGet",
  POST: "HttpPost",
  PUT: "HttpPut",
  PATCH: "HttpPatch",
  DELETE: "HttpDelete",
};

/** Emit one ControllerBase per api whose route list is non-empty: each `route`
 *  becomes an action that constructs the target command/query from its
 *  (wire-coerced) params and `_mediator.Send`s it.
 *
 *  Route templates are ABSOLUTE and carry `API_BASE_PATH` — a `[Http*]`
 *  template with a leading slash is root-absolute in ASP.NET, so the prefix has
 *  to be IN the template; a class-level `[Route("api")]` would be ignored.
 *  A slot shared with the auto-derived surface is this controller's alone: the
 *  derived controller yields it (`_api/explicit-route-mount.ts`), so
 *  `AmbiguousMatchException` cannot fire. */
export function emitExplicitRouteController(
  api: Pick<ApiIR, "name" | "routeStatuses">,
  routes: readonly RouteIR[],
  contexts: readonly EnrichedBoundedContextIR[],
  ns: string,
  out: Map<string, string>,
): void {
  if (routes.length === 0) return;
  const byName = new Map<string, EnrichedBoundedContextIR>(contexts.map((c) => [c.name, c]));
  const nsUsings = new Set<string>();
  const actions: string[] = [];
  const bodyRecords: string[] = [];
  for (const r of routes) {
    const resolved = resolveRoute(r, byName);
    if (!resolved) continue;
    const ctx = resolved.context;
    const { routed } = resolved;
    const cmd = routed.kind === "command" ? routed.handler : undefined;
    const qry = routed.kind === "query" ? routed.handler : undefined;
    const h = routed.handler;
    // paged-run queryHandler: a GET whose criterion params ride the query string
    // alongside page/pageSize/sort/dir; dispatches the dedicated paged Query and
    // returns the `Paged<Agg>Response` envelope.
    if (!h.extern && h.returnType && pagedReturn(h.returnType)) {
      const run = pagedRunStmt(h, ctx);
      nsUsings.add(`${ns}.${ROLE_ROOT.Application}.${plural(run.aggName)}.Queries`);
      // Each wire slot is one action parameter: a flat param, or a field of a
      // `query` record param (the Query record carries the record flattened).
      const slots = routedParamBindings(r, h, ctx).flatMap((b) => b.slots);
      const bind = slots.map((s) => {
        const p: ParamIR = { name: s.name, type: s.type };
        return s.source === "path"
          ? pathActionParam(p)
          : queryActionParam(p, { wire: { ns, ctx } });
      });
      const actionParams = [
        ...bind.map((b) => b.actionParam),
        ...csPagedQueryParams(pagedRunSortDefault(h, ctx)),
      ].join(", ");
      const queryArgs = [...bind.map((b) => b.commandArg), "page", "pageSize", "sort", "dir"].join(
        ", ",
      );
      actions.push(
        `    [HttpGet("${explicitRoutePath(r)}")]\n` +
          routedResponseDecls("    [ProducesResponseType(200)]", r, h, ctx) +
          `    public async Task<IActionResult> ${DOMAIN_NAMES.csharp.type(h.name)}(${actionParams})\n` +
          `    {\n        var ${RESULT_LOCAL} = await _mediator.Send(new ${DOMAIN_NAMES.csharp.type(handlerSlice(h, ctx, ns, "Query", out).typed.name)}Query(${queryArgs}));\n        return Ok(${RESULT_LOCAL});\n    }`,
      );
      continue;
    }
    const agg = primaryAgg(h);
    // A DSL-bodied handler files under its home aggregate; an extern handler —
    // and a DSL-bodied handler that touches no aggregate at all — lives in the
    // neutral `Application/Handlers/` namespace.
    const kind: "Command" | "Query" = cmd ? "Command" : "Query";
    nsUsings.add(h.extern ? EXTERN_HANDLERS_NS(ns) : handlerHome(ns, agg, kind).ns);

    // Split params: those bound by a `{token}` in the route path stay URL params;
    // the rest ride in one `[FromBody]` request record. (Multiple bare complex
    // action params would each be inferred `[FromBody]`, which ASP.NET rejects,
    // and a simple type would silently bind from the query string instead.)
    // A `command`/`query` record param FLATTENS into its fields (the Mediator
    // record + `[FromBody]` body carry the flat fields, byte-identical to the
    // flat-param form), extern handlers included (their impl receives the
    // request record built from the same fields).  Then split on the route
    // `{token}`s as before.
    // On a bodyless method (GET / DELETE) the unbound params ride the query
    // string instead (`routedParamSource`), each a `[FromQuery]` action param.
    const effParams = flatHandlerParams(h, ctx);
    const source = (p: ParamIR) => routedParamSource(p.name, r, false);
    const urlParams = effParams.filter((p) => source(p) !== "body");
    const bodyParams = effParams.filter((p) => source(p) === "body");
    const urlArg = new Map(
      urlParams.map((p) => [
        p.name,
        source(p) === "path"
          ? pathActionParam(p)
          : queryActionParam(p, { bindRequired: true, wire: { ns, ctx } }),
      ]),
    );

    const actionParamParts = urlParams.map((p) => urlArg.get(p.name)!.actionParam);
    // The derived request this route carries (`routedRequestSlot`) binds the
    // derived controller's own request DTO, so the body is judged — its NUL
    // refusal, its merge patch — as the derived route's is.
    const request = routedRequestSlot(ctx, r, h);
    const requestArgs = new Map<string, string>();
    let bodyRecName: string | undefined;
    if (request) {
      const { slot } = request;
      const aggName = slot.aggregate.name;
      const names =
        slot.kind === "create"
          ? createRequestFieldsOf(slot.aggregate).map((f) => f.name)
          : slot.operation!.params.map((q) => q.name);
      const args =
        slot.kind === "create"
          ? createCommandArgs(slot.aggregate, createRequestFieldsOf(slot.aggregate), ctx, ns)
          : operationCommandArgs(slot.operation!, ctx, ns);
      for (const [i, n] of names.entries()) requestArgs.set(n, args[i]!);
      const dto =
        slot.kind === "create"
          ? `Create${aggName}Request`
          : `${DOMAIN_NAMES.csharp.type(operationNameOf(ctx.payloads, slot.aggregate, slot.operation!.name))}Request`;
      nsUsings.add(`${ns}.${ROLE_ROOT.Application}.${plural(aggName)}.Requests`);
      actionParamParts.push(`[FromBody] ${dto} request`);
    } else if (bodyParams.length > 0) {
      bodyRecName = `${DOMAIN_NAMES.csharp.type(h.name)}Body`;
      const fields = bodyParams
        .map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.prop(p.name)}`)
        .join(", ");
      bodyRecords.push(`public sealed record ${bodyRecName}(${fields});`);
      actionParamParts.push(`[FromBody] ${bodyRecName} body`);
    }
    const actionParams = actionParamParts.join(", ");
    // Command/query ctor args stay in flat declared order: path params coerce
    // from the route token, body params read off `body.<Pascal>` (or convert
    // from the derived request DTO).
    const ctorArgList = effParams.map(
      (p) =>
        urlArg.get(p.name)?.commandArg ??
        requestArgs.get(p.name) ??
        `body.${DOMAIN_NAMES.csharp.prop(p.name)}`,
    );
    // A handler that applies a merge patch reads which keys the body carried;
    // a route that carries every key sends them all.
    if (handlerMergePatchRecords(ctx, h).size > 0) {
      ctorArgList.push(
        request?.patched
          ? "request.PatchedKeys()"
          : `new HashSet<string> { ${bodyParams.map((p) => JSON.stringify(p.name)).join(", ")} }`,
      );
    }
    const ctorArgs = ctorArgList.join(", ");

    const rec = `${DOMAIN_NAMES.csharp.type(h.extern ? h.name : handlerSlice(h, ctx, ns, kind, out).typed.name)}${kind}`;
    const attr = HTTP_ATTR[r.method] ?? "HttpGet";
    // A query always returns; a command returns only with an explicit type.  A
    // scaffolded read declares `<Agg>Response` — normalise to the entity the
    // handler returns so the projection fires on it.
    const retType = normalizeHandlerReturn(
      kind === "Query" ? qry!.returnType : cmd?.returnType,
      ctx,
    );
    let sendBlock: string;
    const ok = routeSuccess(api, r, h);
    // The success response the action DECLARES: a single entity return names its
    // `<Agg>Response` schema (the same `[ProducesResponseType]` the derived read
    // actions carry), any other return an untyped 200, and a void handler 204.
    // `IActionResult` is opaque to Swashbuckle, so without the attribute the
    // spec publishes no body schema where node publishes one.
    let successDecl = retType
      ? "    [ProducesResponseType(200)]"
      : "    [ProducesResponseType(204)]";
    const er = h.extern ? undefined : entryResult(h);
    let armDecls = "";
    if (er && retType?.kind === "union") {
      // An expected-failure result: an error record answers problem+json at
      // its mapped status, a success record 200 through the union base.
      // A union with error arms answers only its success arms at 200.
      const success = splitUnionSuccessTags(retType.variants, ctx) ? "Success" : "";
      successDecl = `    [ProducesResponseType(typeof(${handlerResultCs(h, retType, ns)}${success}), 200)]`;
      const declared = new Set(routedErrorStatuses(r, h, ctx));
      armDecls = entryErrorStatuses(er, ctx)
        .filter((st) => !declared.has(st))
        .map((st) => `    ${csProblemResponseAttr(st, "")}\n`)
        .join("");
      sendBlock =
        `        var result = await _mediator.Send(new ${rec}(${ctorArgs}));\n` +
        entryControllerAnswer(er, retType, ctx, ns, "result", "        ").join("\n");
    } else if (retType && ok.body === "id-object") {
      // A result of type `X id` answers `{ "id": … }` through the same
      // `Create<Agg>Response` the derived create declares, at the route's
      // declared status; the mediator still answers the bare id to its other
      // callers.
      const aggregate = ok.idOf!;
      nsUsings.add(`${ns}.${ROLE_ROOT.Application}.${plural(aggregate)}.Responses`);
      successDecl = `    [ProducesResponseType(typeof(Create${aggregate}Response), ${ok.status})]`;
      sendBlock =
        `        var ${RESULT_LOCAL} = await _mediator.Send(new ${rec}(${ctorArgs}));\n` +
        `        return StatusCode(${ok.status}, new Create${aggregate}Response(${RESULT_LOCAL}.Value));`;
    } else if (retType) {
      // An aggregate/entity return is projected to its wire-shape `<Agg>Response`
      // — the same projection the auto-derived read endpoints use — so the route
      // serialises the contract, not the raw domain entity. Scalar / id returns
      // serialise as-is.
      const info = wireTypeInfo(retType, "response");
      let okExpr: string = RESULT_LOCAL;
      // Extern handlers own their return shape (no home aggregate to project
      // through) — serialise the impl's value as-is.
      if (!h.extern && info.refKind === "entity") {
        const owning =
          ctx.aggregates.find((a) => a.name === info.base) ??
          ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base));
        if (owning) {
          okExpr = projectToResponse(RESULT_LOCAL, retType, ctx);
          nsUsings.add(`${ns}.${ROLE_ROOT.Application}.${plural(owning.name)}.Responses`);
          if (!info.isCollection)
            successDecl = `    [ProducesResponseType(typeof(${info.base}Response), 200)]`;
        }
      }
      // A scalar / id return crosses the same wire boundary.  An `<Agg> id` is a
      // domain id RECORD, which System.Text.Json serialised as `{"value": "…"}`
      // where every other backend answers the bare id; `money` / `datetime` /
      // `decimal` likewise take their canonical wire spelling only through
      // `projectToResponse`.  Found by the `handler-aggregate-ops` corpus
      // fixture (M-T9.42 slice 2) — the per-backend string test pinned
      // `return Ok(result);` and passed.
      if (!h.extern && (info.refKind === "primitive" || info.refKind === "id")) {
        okExpr = projectToResponse(RESULT_LOCAL, retType, ctx);
      }
      // A bare CLR `string` return must be sent as JSON EXPLICITLY (M-T6.73).
      // `Ok(<string>)` is the one value shape ASP.NET does not serialise as
      // JSON: `StringOutputFormatter` claims a raw string for `text/plain`, so
      // the route answered `text/plain: hi` where every other backend answers
      // `application/json: "hi"` — measured on a booted app, and invisible until
      // the route was reachable at all.  Every other type (int, bool, decimal,
      // an entity's response DTO) already falls through to the JSON formatter,
      // so this stays narrow: `renderCsType` naming `string` is exactly the set
      // that formatter intercepts.
      const csRet = renderCsType(retType).replace(/\?$/, "");
      // A `T?` entity return answers its miss as the find-absence 404 (the
      // shared exception filter renders it), never an empty-bodied 200.
      const absentGuard =
        !h.extern && routedAbsenceAnswers404(h, ctx)
          ? `\n        if (${RESULT_LOCAL} is null) ${dotnetFindAbsenceThrow(ns)}`
          : "";
      sendBlock =
        csRet === "string"
          ? `        var ${RESULT_LOCAL} = await _mediator.Send(new ${rec}(${ctorArgs}));${absentGuard}\n        return new JsonResult(${okExpr});`
          : `        var ${RESULT_LOCAL} = await _mediator.Send(new ${rec}(${ctorArgs}));${absentGuard}\n        return Ok(${okExpr});`;
    } else {
      sendBlock = `        await _mediator.Send(new ${rec}(${ctorArgs}));\n        return NoContent();`;
    }
    actions.push(
      `    [${attr}("${explicitRoutePath(r)}")]\n` +
        routedResponseDecls(successDecl, r, h, ctx) +
        armDecls +
        `    public async Task<IActionResult> ${DOMAIN_NAMES.csharp.type(h.name)}(${actionParams})\n` +
        `    {\n${sendBlock}\n    }`,
    );
  }
  if (actions.length === 0) return;
  // An action's response projection can name a `Domain.Common` type — a
  // provenanced field's `Provenanced<T>`, a masked field's `RequestContext`
  // principal read.  Scanned off the emitted text, so the using is present
  // exactly when something in the file needs it.
  if (DOMAIN_COMMON_TYPE_REF.test(`${actions.join("\n")}\n${bodyRecords.join("\n")}`))
    nsUsings.add(`${ns}.${ROLE_ROOT.Domain}.Common`);
  const usings = sortedCsUsings(nsUsings);
  const className = `${api.name}RoutesController`;
  const bodyBlock = bodyRecords.length > 0 ? `${bodyRecords.join("\n")}\n\n` : "";
  out.set(
    `${ROLE_ROOT.Api}/${className}.cs`,
    `// Auto-generated.
using System;
using System.Threading.Tasks;
using Mediator;
using Microsoft.AspNetCore.Mvc;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;
${usings.join("\n")}

namespace ${ns}.Api;

${bodyBlock}[ApiController]
public sealed class ${className} : ControllerBase
{
    private readonly IMediator _mediator;
    public ${className}(IMediator mediator) => _mediator = mediator;

${actions.join("\n\n")}
}
`,
  );
}

/** The projection a handler's declared return names (`P` or `P[]`), if any. */
function projectionReturnOf(h: Handler): { name: string; many: boolean } | undefined {
  const rt = h.returnType;
  const el = rt?.kind === "array" ? rt.element : rt;
  if (el?.kind !== "entity" || el.declKind !== "projection") return undefined;
  return { name: el.name, many: rt?.kind === "array" };
}
