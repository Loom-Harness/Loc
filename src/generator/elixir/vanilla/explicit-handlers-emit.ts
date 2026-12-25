// ---------------------------------------------------------------------------
// Explicit application/transport layer → plain Ecto/Phoenix emission
// (unfoldable-api-derivation.md, Layers 3-4; A2 slice — the Phoenix sibling of
// the .NET A1 emitter in `src/generator/dotnet/explicit-handlers-emit.ts`).
//
// Reads the explicit `commandHandler` / `queryHandler` context members and the
// `route <METHOD> "<path>" -> <Ctx>.<Handler>` api bindings shipped in #1756.
// The concept is the same as .NET's (per-context handler emission + one route
// controller per served api), but the SHAPE is Phoenix-idiomatic and this
// backend is the most divergent: it has no shared workflow spine, only the
// bespoke `with`-chain engine in `workflow-execution-emit.ts`.  We REUSE that
// engine's `lowerStatements` seam (each fallible step becomes a `<-` clause
// threaded through a `with ... do ... end`) but write our own handler shell:
//
//   commandHandler / queryHandler  → `<App>.<Ctx>.Handlers.<Name>` module with
//     `run/1`: destructure the referenced params off the string-keyed map, run
//     the lowered with-chain, and end the do-branch with `{:ok, <returnValue>}`.
//   route <M> <p>                  → one `<Api>RoutesController` per served api
//     with a `def <snake(handler)>(conn, params)` per route calling
//     `<HandlerMod>.run(params)` through a shared `respond/2`.
//
// savesAtExit — the workflow model's "load → mutate → save at exit" — is the
// workflow engine's: an `op-call` that can run in memory calls the context's
// `__apply_<op>_<agg>` and rebinds the handle, and the handle is written once
// by `__save_<agg>` at its save point (`save-plan.ts`); any other `op-call`
// persists through its own context fn (`<op>_<agg>`).
// ---------------------------------------------------------------------------

import { dispatchedRecord } from "../../../ir/plan/command-bus.js";
import { auditedHandlerWrite } from "../../../ir/plan/handler-audit.js";
import { type HandlerHatch, type HatchHost, handlerHatch } from "../../../ir/plan/handler-hatch.js";
import {
  bodyIsolation,
  handlerNeedsCurrentUser,
  handlerScope,
  refsRead,
} from "../../../ir/plan/index.js";
import { handlerPatchedFields } from "../../../ir/plan/request-slot.js";
import { handlerConcurrency, routeConcurrency } from "../../../ir/plan/route-concurrency.js";
import {
  resolveRoute as resolveRouteHandler,
  sentHandler,
} from "../../../ir/plan/route-handler.js";
import { routeSuccess } from "../../../ir/plan/route-success.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  ApiIR,
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  ExprIR,
  QueryHandlerIR,
  RouteIR,
  SystemIR,
  WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";
import { isMaterializedProjection } from "../../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../../ir/types/wire-types.js";
import { aggregatesNeedConcurrency } from "../../../ir/util/aggregate-flags.js";
import { type EntryResult, entryResult } from "../../../ir/util/entry-result.js";
import { requestRecordFor, routedAbsenceAnswers404 } from "../../../ir/util/handler-contracts.js";
import {
  type PagedRunStmt,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGates,
  pagedRunGatesUseCurrentUser,
  pagedRunReadsList,
  pagedRunSortDefault,
  requirePagedRunStmt,
} from "../../../ir/util/paged-run.js";
import {
  isPagedRun,
  routedParamBindings,
  routedParamSource,
  routeReadsBody,
} from "../../../ir/util/routed-handler.js";
import {
  walkExprDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../../../ir/util/walk.js";
import { bodyWriteScopeGuards, writeScopeContext } from "../../../ir/util/write-scope-guards.js";
import { hatchStub } from "../../../util/hatch.js";
import { FIND_ABSENT_DETAIL } from "../../../util/repository-contract.js";
import { ROW_VERSION_COLUMN } from "../../../util/row-version.js";
import { claimsDerivedSlot } from "../../_api/explicit-route-mount.js";
import { renderPhoenixDomainOperation, renderPhoenixLogCall } from "../../_obs/render-phoenix.js";
import {
  camelId,
  DOMAIN_NAMES,
  opCreate,
  opDestroy,
  opOperation,
  ELIXIR_RUNTIME as RT,
} from "../../_symbols/plan.js";
import type { PipelineStep } from "../../_workflow/stmt-target.js";
import type { ApiRoute } from "../api-emit.js";
import { contextAliasOf } from "../context-alias.js";
import { projectionRowModule } from "../dispatch-emit.js";
import { contextFindFn } from "../find-facade-name.js";
import {
  apiFile,
  apiModule,
  areaNamespace,
  contextAreaFile,
  contextFile,
  kernelModule,
  platformModule,
  webPlatformModule,
} from "../layout.js";
import { type RenderCtx, renderExpr } from "../render-expr.js";
import { type StrictIngressField, strictIngressFields } from "../wire-policy-ex.js";
import { aggregateUsesPrincipalContextFilter, findUsesPrincipal } from "./capability-filter.js";
import { renderControllerSerialize } from "./controller-serialize.js";
import {
  contextsHaveWireDenials,
  denialMessage,
  denialOverrides,
  denialResponse,
  respondErrorTail,
} from "./denial.js";
import {
  entrySerializers,
  opResultNames,
  renderEntryOutcome,
  renderEntryResponders,
} from "./entry-result-emit.js";
import {
  hatchGates,
  hatchModules,
  renderHatchHandlerModule,
  renderHatchPortModule,
} from "./hatch-wrapper.js";
import type { ElixirHelperUses } from "./helper-uses.js";
import { opHasWhenGate, renderProblemVariantHelper } from "./operation-returns-emit.js";
import {
  PAGE_CALL_ARGS,
  PAGE_PARAM_HELPER,
  PAGE_WITH_CLAUSES,
  pagingElseArm,
} from "./page-param.js";
import {
  renderPatchNullPlug,
  renderRequiredParamsPlug,
  renderStrictParamsPlug,
  requiredWireParams,
} from "./problem-details-emit.js";
import { projectionReadsModule, projectionWireFn } from "./projections-emit.js";
import {
  findParamCoercion,
  findParamRead,
  type QueryParam,
  queryParamSpecs,
  renderQueryParamHelpers,
  type ScopedQueryParam,
} from "./query-param.js";
import {
  EXPECTED_VERSION_BIND,
  EXPECTED_VERSION_PARAM,
  expectedVersionHelper,
} from "./version-check-ex.js";
import {
  type BodyLine,
  bodyReadsActor,
  factoryStampsActor,
  lookupServiceTier,
  lowerStatements,
  tagsNotFoundMiss,
} from "./workflow-execution-emit.js";
import { type SentRecordResolver, workflowBodies } from "./workflow-sends.js";

const N = DOMAIN_NAMES.elixir;

type Handler = CommandHandlerIR | QueryHandlerIR;

/** One `"wireName" => snake_var` binding of the `run/1` string-keyed params
 *  destructure.  `key` is the wire name the request arrives under; `var` is the
 *  snake-cased local the destructure introduces. */
interface Destructure {
  key: string;
  var: string;
  /** The request may leave the key out (a `T?` field): it binds `nil` then, where
   *  a required key's absence fails the match. */
  nullable?: boolean;
}

/** The `command`/`query` RECORD param names of a handler — the params whose
 *  `.field` access FLATTENS to a per-field destructured local (M-T5.10).  A
 *  plain id/scalar param is not a record. */
function recordParamNames(h: Handler, ctx: EnrichedBoundedContextIR): Set<string> {
  return new Set(h.params.filter((p) => requestRecordFor(p.type, ctx)).map((p) => p.name));
}

/** Record `e` into `acc` (record-param name → the field names read) when it is
 *  a `<record>.<field>` member read off a RECORD param.  A record param is
 *  flattened into exactly the fields the body reads, so only referenced fields
 *  are destructured — an unused binding would trip
 *  `mix compile --warnings-as-errors`. */
function noteRecordFieldAccess(
  e: ExprIR,
  records: ReadonlySet<string>,
  acc: Map<string, Set<string>>,
): void {
  if (
    e.kind !== "member" ||
    e.receiver.kind !== "ref" ||
    e.receiver.refKind !== "param" ||
    !records.has(e.receiver.name)
  ) {
    return;
  }
  let fields = acc.get(e.receiver.name);
  if (!fields) {
    fields = new Set<string>();
    acc.set(e.receiver.name, fields);
  }
  fields.add(e.member);
}

/** Every record-field access reachable from `e`, at any depth.  A field read
 *  only inside a `duration`, an interpolated `i18nFormat` hole or a
 *  block-bodied lambda is still destructured — otherwise the emitted body
 *  names a variable `run/1` never bound. */
function collectRecordFieldAccess(
  e: ExprIR | undefined,
  records: ReadonlySet<string>,
  acc: Map<string, Set<string>>,
): void {
  walkExprDeep(e, (n) => noteRecordFieldAccess(n, records, acc));
}

/** Statement driver for {@link collectRecordFieldAccess}: every expression of
 *  every workflow statement, descending the `for-each` / `if-let` bodies. */
function collectRecordFieldsInStmt(
  st: WorkflowStmtIR,
  records: ReadonlySet<string>,
  acc: Map<string, Set<string>>,
): void {
  walkWorkflowStmtExprsDeep(st, (n) => noteRecordFieldAccess(n, records, acc));
}

/** The `run/1` params destructure of a handler.  A plain id/scalar param binds
 *  from its wire-name key; a `command`/`query` RECORD param is FLATTENED — each
 *  field the body reads (`cmd.<field>`) binds from the SAME key an equivalent
 *  flat param would, so the request wire is identical either way.  Only
 *  referenced fields/params are bound (unused → `--warnings-as-errors`).  Also
 *  returns the record-param name set so the body renderer can rewrite
 *  `cmd.<field>` → the flat local. */
function handlerDestructure(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  stmts: WorkflowStmtIR[] = h.statements,
  returnValue: ExprIR | undefined = h.returnValue,
): { entries: Destructure[]; records: Set<string> } {
  const records = recordParamNames(h, ctx);
  // Non-record (id/scalar) params referenced anywhere in the body/return.  This
  // set also contains record param NAMES (their member receiver is a param ref),
  // but those are handled via the flattened field path below, not as scalars.
  const scalarRefs = new Set<string>();
  for (const n of refsRead(stmts, [returnValue], "param")) scalarRefs.add(n);
  // Record-param field accesses (`cmd.<field>`) → which fields to destructure.
  const fieldRefs = new Map<string, Set<string>>();
  for (const st of stmts) collectRecordFieldsInStmt(st, records, fieldRefs);
  collectRecordFieldAccess(returnValue, records, fieldRefs);

  const entries: Destructure[] = [];
  const seen = new Set<string>();
  // The map key is the WIRE name: Phoenix hands `params` over with the keys the
  // client sent, and every client (the published spec, the other four backends'
  // goldens) spells a multi-word param `commitSha`, not `commit_sha` — a snake key
  // would make every well-formed request a MatchError.  Only the local is
  // snake-cased, as in the workflow emitter.
  const push = (name: string, nullable = false): void => {
    if (seen.has(name)) return;
    seen.add(name);
    entries.push({ key: name, var: N.binding(name), ...(nullable ? { nullable } : {}) });
  };
  for (const p of h.params) {
    const rec = requestRecordFor(p.type, ctx);
    if (rec) {
      const used = fieldRefs.get(p.name);
      if (!used) continue;
      for (const f of rec.fields) {
        if (used.has(f.name)) push(f.name, wireTypeInfo(f.type, "request").isNullable);
      }
    } else if (scalarRefs.has(p.name)) {
      push(p.name);
    }
  }
  return { entries, records };
}

/** Compose the lowered body lines into the `run/1` inner body: the with-chain of
 *  fallible clauses, whose `do`-branch runs any `emit` side-effects then returns
 *  `{:ok, <returnValue>}`.  When the body has no fallible clause (a pure
 *  `return <literal>`), there is no `with` — just the result (and emits). */
function assembleHandlerBody(
  lines: BodyLine[],
  resultExpr: string,
  /** A `T?` entity return: a nil result answers the find-absence 404 term the
   *  controller's `{:not_found, detail}` arm renders, never `{:ok, nil}`. */
  absentIs404 = false,
  /** An expected-failure result's outcome tuple (`renderEntryOutcome`),
   *  closing the do-branch verbatim in place of `{:ok, <result>}`. */
  outcome?: string,
): string {
  const withClauses = lines.filter((l) => l.kind === "with-clause");
  const emitLines = lines.filter((l) => l.kind === "emit");
  const doLines = [
    ...emitLines.map((l) => l.text),
    ...(outcome !== undefined
      ? [outcome]
      : absentIs404
        ? [
            `case ${resultExpr} do`,
            `  nil -> {:error, {:not_found, ${JSON.stringify(FIND_ABSENT_DETAIL)}}}`,
            `  ${RT.found} -> {:ok, ${RT.found}}`,
            `end`,
          ]
        : [`{:ok, ${resultExpr}}`]),
  ];
  if (withClauses.length === 0) {
    return doLines.map((l) => `    ${l}`).join("\n");
  }
  const clauseBlock = withClauses
    .map((l, i) => (i === 0 ? `    with ${l.text}` : `         ${l.text}`))
    .join(",\n");
  return `${clauseBlock} do\n${doLines.map((l) => `      ${l}`).join("\n")}\n    end`;
}

/** The OTP app atom for `Application.get_env` — snake_case of the app module. */
const appAtom = (appModule: string): string =>
  appModule.replace(/([A-Z])/g, (_, c, i) => (i ? "_" : "") + c.toLowerCase());

/** The scaffold-once user impl module — `<App>.<Ctx>.Handlers.<Name>Impl` —
 *  implementing the generated port.  It raises `NotImplementedError` (answered
 *  501) until filled in (marker on line 1 → CLI writer preserves it on regen). */
function renderExternImplModule(
  h: Handler,
  hatch: HandlerHatch,
  kindLabel: "commandHandler" | "queryHandler",
  appModule: string,
  ctx: EnrichedBoundedContextIR,
): string {
  const mods = hatchModules(appModule, ctx, h);
  const appSnake = appAtom(appModule);
  const ctxSnake = N.stem(ctx.name);
  const fileRel = contextAreaFile(appSnake, ctxSnake, "handlers", `${N.stem(h.name)}_impl.ex`);
  return `# This file is yours: it is written only when it is missing, and
# regeneration never overwrites it, so your implementation survives.
# Replace the \`raise\` with the extern handler's real logic (the one
# external-service call this handler wraps).
defmodule ${mods.impl} do
  @moduledoc """
  Hand-written implementation for the extern ${kindLabel} \`${h.name}\`.
  \`handle/2\` receives the request and \`ctx\` the generated wrapper builds:
  the context's repositories inside the handler's unit of work, \`emit\` for its
  events${hatch.ctx.principal ? ", and the caller as `current_user`" : ""}.  Return \`{:ok, result}\` or \`{:error, reason}\`.
  """

  @behaviour ${mods.port}

  @impl true
  def handle(request, ctx) do
    _ = {request, ctx}
    raise ${kernelModule(appModule, "NotImplementedError")},
          "extern ${kindLabel} \`${h.name}\` is not implemented — fill in ${fileRel}"
  end
end
`;
}

/** The wrapper module of a hand-written handler (`handlerHatch`).  Its gates
 *  read the request through the same flattened locals a bodied handler's
 *  statements do. */
function renderExternHandlerModule(
  h: Handler,
  hatch: HandlerHatch,
  kindLabel: "Command handler" | "Query handler",
  appModule: string,
  ctx: EnrichedBoundedContextIR,
  resourceModules: Map<string, string>,
): string {
  const contextModuleFq = `${appModule}.${N.type(ctx.name)}`;
  const { entries, records } = handlerDestructure(h, ctx, hatchGates(hatch), undefined);
  return renderHatchHandlerModule(h, hatch, ctx, kindLabel, {
    appModule,
    locals: entries,
    renderCtx: {
      thisName: "record",
      contextModule: contextModuleFq,
      resourceModules,
      recordParams: records,
    },
  });
}

/** Render one handler module — `<App>.<Ctx>.Handlers.<Name>` exposing `run/1`. */
function renderHandlerModule(
  h: Handler,
  kindLabel: "Command handler" | "Query handler",
  appModule: string,
  ctx: EnrichedBoundedContextIR,
  resourceModules: Map<string, string>,
  sys?: SystemIR,
  hatchHost?: HatchHost,
  /** A workflow `send` reaches this handler: its body also runs through
   *  `run_in_transaction`, inside a transaction the sender holds. */
  joined = false,
): string {
  const hatch = handlerHatch(h, ctx, hatchHost);
  if (hatch) return renderExternHandlerModule(h, hatch, kindLabel, appModule, ctx, resourceModules);
  const ctxModule = N.type(ctx.name);
  const contextModuleFq = `${appModule}.${ctxModule}`;
  const moduleName = `${areaNamespace(contextModuleFq, "handlers")}.${N.type(h.name)}`;

  // M-T5.10: flatten `command`/`query` record params into their referenced
  // fields (destructured off the string-keyed `run/1` map) and rewrite the
  // body's `cmd.<field>` reads to those flat locals via `renderCtx.recordParams`.
  const { entries, records } = handlerDestructure(h, ctx);
  // A principal-filtered `Repo.run` read needs the request actor: `run` takes
  // it as a second argument (the routes controller passes the conn's
  // `current_user`) and the read forwards it as the retrieval's opt.
  const threadsActor = handlerThreadsActor(h, ctx);
  const renderCtx: RenderCtx = {
    thisName: "record",
    contextModule: contextModuleFq,
    resourceModules,
    recordParams: records,
    // A `getById` miss names the row ("Order <id> not found"), as on the other
    // four backends and on this one's own GET-by-id route.  The routes
    // controller below carries the matching `{:not_found, detail}` arm (gated on
    // `handlerLoadsById`).  Was the generic "Resource not found" until the
    // `handler-aggregate-ops` corpus fixture compared it to the golden.
    tagGetByIdMiss: true,
    // Domain-service call wiring (domain-services.md rev. 4, Elixir decision B)
    // — the same two fields the workflow emitter threads, and for the same
    // reason.  Without them the `domain-service` render arm falls through to the
    // PURE shape and emits `D.Domain.Services.Registration.is_holder_free(...)`
    // for a READING op, whose fn is not on a `Domain.Services` module at all: it
    // is a context function on `D.<Ctx>` (the ambient `Repo` is what a reading
    // op needs, so there is no port to thread).  That module does not exist, so
    // the handler raised `UndefinedFunctionError` at the first call — a runtime
    // fault out of code that compiles (ledger
    // `M-T5.14-reading-service-readport-not-threaded`).  A PURE call still
    // resolves to `undefined` here and keeps the module shape, byte-identical.
    domainServiceTier: (service, opName) => lookupServiceTier(ctx, service, opName),
    readingServiceModule: contextModuleFq,
    ...(threadsActor ? { repoRunActor: true } : {}),
    writeScope: writeScopeContext(h.statements, ctx),
  };

  // The `return <expr>` is rendered into the with-chain's do-branch by
  // `assembleHandlerBody`, so its refs are downstream READS of the body's
  // bindings — pass it as the trailing read scope.  Without it a `let` whose
  // only reader is the return got `_`-prefixed by the unused-bind rule
  // (M-T6.21) and the do-branch referenced an undefined variable, a hard
  // `** (CompileError)` rather than the warning the rule exists to silence.
  // The write's `If-Match` precondition (`handlerConcurrency`): the route lays
  // the client's tag over the request map as `__expected_version`; a stale one
  // fails the chain right after the load with the 409 term naming the row.
  const cc = handlerConcurrency(ctx, h);
  const lines = lowerStatements(h.statements, contextModuleFq, renderCtx, ctx, {
    afterStmt: (i, bound) =>
      cc?.readsIfMatch && i === cc.loadIndex && bound !== undefined
        ? [
            {
              kind: "with-clause",
              text: `:ok <- if(Map.get(params, ${JSON.stringify(EXPECTED_VERSION_PARAM)}) in [nil, ${bound}.${ROW_VERSION_COLUMN}], do: :ok, else: {:error, {:conflict, ${JSON.stringify(cc.aggregate.name)}, ${renderExpr(cc.idArg, renderCtx)}}})`,
            },
          ]
        : undefined,
    trailing: h.returnValue ? [h.returnValue] : [],
    // `assembleHandlerBody` closes with `{:ok, <return expr>}`, never with the
    // last bound name — so no statement's bind is the result slot here.
    ownResult: true,
    saves: h.savesAtExit,
    sys,
    // The audit rows the writes owe, recorded as the derived routes record them.
    audit: (st) => {
      const w = auditedHandlerWrite(st, ctx);
      // A named operation records its own row in the context function that runs
      // it (the persisting one, or the in-memory step the save completes).
      if (!w || w.kind === "operation") return undefined;
      const subject = N.binding(w.subject);
      const wire = `${appModule}.Audit.Wire.wire(${subject})`;
      const operationId = camelId(
        w.kind === "create"
          ? opCreate(w.aggregate)
          : w.kind === "destroy"
            ? opDestroy(w.aggregate)
            : opOperation(w.aggregate, w.action),
      );
      const record = (beforeExpr: string, afterExpr: string): PipelineStep => ({
        kind: "let",
        pattern: "_",
        expr: `${appModule}.Audit.record(${appModule}.Repo, %{operation_id: ${JSON.stringify(operationId)}, action: ${JSON.stringify(w.action)}, target_type: ${JSON.stringify(w.aggregate)}, target_id: ${subject}.id, before: ${beforeExpr}, after: ${afterExpr}})`,
      });
      return w.kind === "create"
        ? { after: [record("nil", wire)], before: [] }
        : { after: [], before: [record(wire, "nil")] };
    },
    // The log line and the counter a derived route raises for the same
    // operation, as links of the chain so they run where the operation does.
    observe: (op) => [
      {
        kind: "let",
        pattern: "_",
        expr: [
          renderPhoenixLogCall(op.event, [
            { name: "aggregate", valueExpr: JSON.stringify(op.aggregate) },
            ...(op.event === "operationInvoked"
              ? [{ name: "op", valueExpr: JSON.stringify(op.op) }]
              : []),
            { name: "id", valueExpr: `${N.binding(op.subject)}.id` },
          ]),
          renderPhoenixDomainOperation(appModule, op.aggregate, op.op),
        ].join("; "),
      },
    ],
  });
  // An expected-failure result (`T or E`) closes the chain with its outcome
  // tuple (`entry-result-emit.ts`); an `error` variant rolls the transaction
  // below back, and `PostCommit` drops the events the body announced.
  const entry = entryResult(h);
  const outcome = entry
    ? renderEntryOutcome(entry, {
        render: (e) => renderExpr(e, renderCtx),
        contextModule: contextModuleFq,
        taggedSubjects: opResultNames(h.statements),
      })
    : undefined;
  const rendered = h.returnValue ? renderExpr(h.returnValue, renderCtx) : ":ok";
  // An aggregate the body saved is read back before it is answered: the save
  // moved its row version, which the bound handle does not carry.
  const returned = h.returnType;
  const resultExpr =
    h.returnValue &&
    h.savesAtExit.length > 0 &&
    returned?.kind === "entity" &&
    returned.declKind === "aggregate"
      ? `(case ${contextModuleFq}.get_${N.stem(returned.name)}(${rendered}.id) do {:ok, row} -> row end)`
      : rendered;
  const absentIs404 = routedAbsenceAnswers404(h, ctx);
  const assembled = assembleHandlerBody(lines, resultExpr, absentIs404, outcome);
  // A body with no with-chain, no absence answer and no expected failure only
  // ever answers `{:ok, _}` (a failure raises); a `{:error, _}` arm on it is
  // unreachable, which `mix compile --warnings-as-errors` refuses.
  const canAnswerError =
    lines.some((l) => l.kind === "with-clause") || absentIs404 || outcome !== undefined;
  // A command handler runs in one transaction (`bodyIsolation`),
  // so a failure part-way through — a row outside the write scope, a later
  // row's precondition, an `error` answer — rolls back the rows it already
  // changed.
  const transaction = canAnswerError
    ? [
        `    ${appModule}.Repo.transaction(fn ->`,
        `      case (`,
        ...assembled.split("\n").map((l) => (l === "" ? l : `    ${l}`)),
        `      ) do`,
        `        {:ok, result} -> result`,
        `        {:error, reason} -> ${appModule}.Repo.rollback(reason)`,
        `      end`,
        `    end)`,
      ]
    : [
        `    ${appModule}.Repo.transaction(fn ->`,
        `      {:ok, result} = (`,
        ...assembled.split("\n").map((l) => (l === "" ? l : `    ${l}`)),
        `      )`,
        `      result`,
        `    end)`,
      ];
  const holdsTransaction =
    entry !== undefined ||
    bodyIsolation(handlerScope(h, kindLabel === "Command handler" ? "command" : "query"))
      .holdsTransaction;
  // A handler a send reaches runs its body through `run_in_transaction/2` too, which
  // answers `{:ok, _} | {:error, _}` and opens no transaction of its own: a
  // rollback inside a nested Ecto transaction would abort the sender's.
  const takesActor = handlerTakesActor(h, ctx, undefined);
  const runInTx = `run_in_transaction(params${takesActor ? ", current_user" : ""})`;
  const transactionOf = (call: string): string[] =>
    canAnswerError
      ? [
          `    ${appModule}.Repo.transaction(fn ->`,
          `      case ${call} do`,
          `        {:ok, result} -> result`,
          `        {:error, reason} -> ${appModule}.Repo.rollback(reason)`,
          `      end`,
          `    end)`,
        ]
      : [
          `    ${appModule}.Repo.transaction(fn ->`,
          `      {:ok, result} = ${call}`,
          `      result`,
          `    end)`,
        ];
  const wrapped = (inner: string[]): string =>
    entry
      ? [
          `    ${platformModule(appModule, "PostCommit")}.transaction(fn ->`,
          ...inner.map((l) => (l === "" ? l : `  ${l}`)),
          `    end)`,
        ].join("\n")
      : inner.join("\n");
  const body = joined
    ? holdsTransaction
      ? wrapped(transactionOf(runInTx))
      : `    ${runInTx}`
    : entry
      ? wrapped(transaction)
      : holdsTransaction
        ? transaction.join("\n")
        : assembled;
  // Alias the context module iff the body actually references the context
  // module — a `with`-clause alone is NOT proof (a handler whose `with`
  // clauses only call `D.Resources.*` references no context module, so the
  // alias would be unused and fail -Werror).  Keys on the same
  // `contextModuleFq` substring the rewrite below uses.
  const hasContextCall = (joined ? assembled : body).includes(contextModuleFq);
  // Rewrite the fully-qualified context module to the alias (kept
  // tidy + short-line-safe), exactly as the workflow emitter does.  Only when
  // there is a context call — otherwise the alias would be unused (-Werror).
  const named = contextAliasOf(contextModuleFq, joined ? `${assembled}\n${body}` : body);
  const aliasOf = (text: string): string => (hasContextCall ? named.apply(text) : text);
  const aliasedBody = aliasOf(body);

  // A merge-patch field (RS-47) is read off the request map by the operation
  // call; it is bound here only when the body also reads it elsewhere, since a
  // key the request left out must not fail the match.
  const patched = handlerPatchedFields(ctx, h);
  const bodyCode = body.replace(/"(?:\\.|[^"\\])*"/g, '""');
  const bound = entries.filter(
    (d) => !patched.has(d.key) || new RegExp(`\\b${d.var}\\b`).test(bodyCode),
  );
  // A key the request may leave out (an optional field, a merge-patch field)
  // reads as `nil`; every other key must be there.
  const strict = bound.filter((d) => !d.nullable && !patched.has(d.key));
  const loose = bound.filter((d) => d.nullable || patched.has(d.key));
  const paramDestructure = `${
    strict.length > 0
      ? `    %{${strict.map((d) => `"${d.key}" => ${d.var}`).join(", ")}} = params\n`
      : ""
  }${loose.map((d) => `    ${d.var} = Map.get(params, "${d.key}")\n`).join("")}`;
  const contextAlias = hasContextCall ? `\n  ${named.alias}` : "";

  const head = (fn: string): string =>
    takesActor
      ? `  @spec ${fn}(map(), term()) :: {:ok, term()} | {:error, term()}
  def ${fn}(params, current_user \\\\ nil) when is_map(params) do`
      : `  @spec ${fn}(map()) :: {:ok, term()} | {:error, term()}
  def ${fn}(params) when is_map(params) do`;
  const bodyDef = joined
    ? `${head("run")}
${aliasedBody}
  end

${head("run_in_transaction")}
${paramDestructure}${aliasOf(assembled)}
  end`
    : `${head("run")}
${paramDestructure}${aliasedBody}
  end`;

  // Any call in the module (the joined `run_in_transaction` half included) needs the
  // macro required.
  const logRequire = bodyDef.includes("Logger.") ? "\n  require Logger" : "";
  return `# Auto-generated.
defmodule ${moduleName} do
  @moduledoc """
  ${kindLabel} \`${h.name}\` — plain Elixir (application layer).
  """${logRequire}
${contextAlias}

${bodyDef}
end
`;
}

/** Does the handler need the request actor — a body that reads `currentUser`
 *  (a `requires` gate or an expression), or a principal-filtered `Repo.run`
 *  read?  Then its `run` takes `current_user` and the route passes it. */
function handlerTakesActor(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  hatchHost: HatchHost | undefined,
): boolean {
  // A hand-written handler's caller is on its `ctx` exactly when the plan says.
  const hatch = handlerHatch(h, ctx, hatchHost);
  if (hatch) return hatch.ctx.principal;
  return (
    handlerNeedsCurrentUser(h, ctx) ||
    handlerThreadsActor(h, ctx) ||
    writeScopeGuardsOf(h, ctx).some((g) => {
      const agg = ctx.aggregates.find((a) => a.name === g.aggName);
      return agg !== undefined && aggregateUsesPrincipalContextFilter(agg);
    })
  );
}

/** Every write-scope re-check in the handler's body. */
function writeScopeGuardsOf(h: Handler, ctx: EnrichedBoundedContextIR) {
  return h.extern ? [] : bodyWriteScopeGuards(h.statements, writeScopeContext(h.statements, ctx));
}

/** Does a (non-extern) handler run a criterion read — `Repo.run(<C>)`, or the
 *  single-row `Repo.find(<C>)` as a `let` or `if let` — whose retrieval reads
 *  the request actor (a principal filter such as `tenantOwned` on its target,
 *  or a `currentUser` criterion)?  Then the read forwards `current_user` as its
 *  opt; without it the retrieval fails closed to no rows. */
function handlerThreadsActor(h: Handler, ctx: EnrichedBoundedContextIR): boolean {
  if (h.extern) return false;
  if (bodyReadsActor([h.statements], ctx)) return true;
  // A create of an aggregate whose lifecycle stamps read the principal hands it
  // to the create seam.
  let stamps = false;
  for (const top of h.statements) {
    walkWorkflowStmtsDeep(top, (st) => {
      if (st.kind === "factory-let" && factoryStampsActor(ctx, st.aggName)) stamps = true;
    });
  }
  return stamps;
}

/** Emit the `run/1` handler modules for every explicit `commandHandler` /
 *  `queryHandler` in a context.  A no-op for a context with none.  Routes are
 *  NOT collected here — they ride on the served `Api`'s `RouteIR`s and are
 *  emitted by `emitExplicitRoutesController` after the per-context loop. */
export function emitExplicitHandlers(
  appModule: string,
  ctx: EnrichedBoundedContextIR,
  out: Map<string, string>,
  resourceModules: Map<string, string> = new Map(),
  sys?: SystemIR,
  /** The hosting deployable: a hand-written handler's plan reads it to decide
   *  whether the caller is on `ctx`. */
  hatchHost?: HatchHost,
  /** The handlers a workflow `send` reaches (`sentHandlerNames`). */
  sentHandlers: ReadonlySet<string> = new Set(),
): void {
  const ctxSnake = N.stem(ctx.name);
  const appSnake = appModule.replace(/([A-Z])/g, (_, c, i) => (i ? "_" : "") + c.toLowerCase());
  const emit = (h: Handler, kind: "Command handler" | "Query handler"): void => {
    out.set(
      contextAreaFile(appSnake, ctxSnake, "handlers", `${N.stem(h.name)}.ex`),
      renderHandlerModule(
        h,
        kind,
        appModule,
        ctx,
        resourceModules,
        sys,
        hatchHost,
        sentHandlers.has(`${ctx.name}.${h.name}`),
      ),
    );
    // Hand-written: the generated port behaviour, and the scaffold-once user
    // impl the wrapper calls through it.
    const hatch = handlerHatch(h, ctx, hatchHost);
    if (hatch) {
      out.set(
        contextAreaFile(appSnake, ctxSnake, "handlers", `${N.stem(h.name)}_port.ex`),
        renderHatchPortModule(h, hatch, ctx, appModule),
      );
      out.set(
        contextAreaFile(appSnake, ctxSnake, "handlers", `${N.stem(h.name)}_impl.ex`),
        hatchStub(
          renderExternImplModule(
            h,
            hatch,
            kind === "Command handler" ? "commandHandler" : "queryHandler",
            appModule,
            ctx,
          ),
          hatch.owner,
        ),
      );
    }
  };
  for (const h of ctx.commandHandlers ?? []) emit(h, "Command handler");
  for (const h of ctx.queryHandlers ?? []) {
    // paged-run queryHandler: no `run/1` handler module — its route action calls
    // the aggregate context's synthesized paged FIND function directly and
    // renders the wire envelope (the generic handler body can't return a paged
    // carrier).  See `emitExplicitRoutesController`.
    if (!h.extern && h.returnType && pagedReturn(h.returnType)) continue;
    emit(h, "Query handler");
  }
  const dispatched = [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].flatMap((h) => {
    const record = elixirDispatchRecord(h, ctx);
    return record ? [{ h, record }] : [];
  });
  if (dispatched.length > 0) {
    const ctxMod = `${appModule}.${N.type(ctx.name)}`;
    const sentOnes = dispatched.filter(({ h }) => sentHandlers.has(`${ctx.name}.${h.name}`));
    const fns = dispatched.flatMap(({ h, record }) => {
      const takesActor = handlerTakesActor(h, ctx, hatchHost);
      const user = takesActor ? "current_user" : "_current_user";
      const args = takesActor ? "record, current_user" : "record";
      const fn = elixirDispatchFn(record);
      const handler = `${areaNamespace(ctxMod, "handlers")}.${N.type(h.name)}`;
      const entry = (name: string, call: string): string =>
        `  @spec ${name}(map(), term()) :: {:ok, term()} | {:error, term()}
  def ${name}(record, ${user} \\\\ nil) when is_map(record),
    do: ${handler}.${call}(${args})`;
      // A handler a send reaches also runs inside the sender's transaction.  A
      // hand-written one opens its own unit of work and joins it.
      return sentHandlers.has(`${ctx.name}.${h.name}`)
        ? [
            entry(fn, "run"),
            entry(
              elixirJoinFn(record),
              handlerHatch(h, ctx, hatchHost) ? "run" : "run_in_transaction",
            ),
          ]
        : [entry(fn, "run")];
    });
    out.set(
      contextFile(appSnake, ctxSnake, "dispatch.ex"),
      `# Auto-generated.
defmodule ${ctxMod}.Dispatch do
  @moduledoc """
  The one entry each request record of \`${ctx.name}\` is dispatched through:
  the record as its string-keyed wire map, and the caller.
  """

${fns.join("\n\n")}
end
`,
    );
    const tags = dispatched.map(({ record }) => `:${elixirDispatchFn(record)}`);
    out.set(
      contextFile(appSnake, ctxSnake, "bus.ex"),
      `# Auto-generated.
defmodule ${ctxMod}.Bus do
  @moduledoc """
  The typed bus of \`${ctx.name}\`: a request tagged by its record runs the
  record's \`Dispatch\` function.  Each clause calls that function directly, so
  a record whose dispatch function is missing fails \`mix compile
  --warnings-as-errors\`; nothing is looked up by name at run time.
  """

  @type request :: ${tags.map((t) => `{${t}, map()}`).join(" | ")}

  @spec dispatch(request(), term()) :: {:ok, term()} | {:error, term()}
  def dispatch(request, current_user \\\\ nil)

${dispatched
  .map(
    ({ record }) =>
      `  def dispatch({:${elixirDispatchFn(record)}, record}, current_user),
    do: ${ctxMod}.Dispatch.${elixirDispatchFn(record)}(record, current_user)`,
  )
  .join("\n\n")}${
  sentOnes.length > 0
    ? `

  @doc """
  Run a record's handler inside the transaction the caller holds (a workflow
  \`send\`): it opens none of its own.
  """
  @spec join(request(), term()) :: {:ok, term()} | {:error, term()}
  def join(request, current_user \\\\ nil)

${sentOnes
  .map(
    ({ record }) =>
      `  def join({:${elixirDispatchFn(record)}, record}, current_user),
    do: ${ctxMod}.Dispatch.${elixirJoinFn(record)}(record, current_user)`,
  )
  .join("\n\n")}`
    : ""
}
end
`,
    );
  }
}

/** The record a handler is dispatched through on elixir (`dispatchedRecord`,
 *  the bus entry it catches), on a handler with no `paged` carrier.
 *  A `T or E` handler's dispatch answers the same tagged result its `run`
 *  does. */
function elixirDispatchRecord(h: Handler, ctx: EnrichedBoundedContextIR): string | undefined {
  if (h.returnType && pagedReturn(h.returnType)) return undefined;
  return dispatchedRecord(ctx, h.name)?.record;
}

/** The dispatch function for a record (`ShipOrder` → `ship_order`). */
function elixirDispatchFn(record: string): string {
  return N.stem(record);
}

/** The dispatch function that runs a record's handler inside the caller's
 *  transaction (`ship_order_in_transaction`). */
function elixirJoinFn(record: string): string {
  return `${elixirDispatchFn(record)}_in_transaction`;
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
 *  `create` catches, or a `paged` handler (neither has a bus entry). */
export function sentRecordResolver(
  appModule: string,
  contexts: readonly EnrichedBoundedContextIR[],
  hatchHost?: HatchHost,
): SentRecordResolver {
  return (context, record) => {
    const ctx = contexts.find((c) => c.name === context);
    const routed = ctx && sentHandler(ctx, record);
    const dispatched = routed && elixirDispatchRecord(routed.handler, ctx);
    const rec = ctx?.payloads.find((p) => p.name === dispatched);
    if (!ctx || !routed || !rec) return undefined;
    return {
      bus: `${appModule}.${N.type(ctx.name)}.Bus`,
      tag: elixirDispatchFn(rec.name),
      fields: rec.fields,
      takesUser: handlerTakesActor(routed.handler, ctx, hatchHost),
    };
  };
}

/** Recover the synthesized `repo-run` statement of a paged-run queryHandler
 *  (`queryHandler H(...): <Agg> paged { let r = Repo.run(<Criterion>(args));
 *  return r }`) — carrying the aggregate + the paged FIND name (`retrievalName`
 *  = `findAllBy<Criterion>`) so the route can call its context function. */
function pagedRunStmt(h: Handler, ctx: EnrichedBoundedContextIR): PagedRunStmt {
  const run = requirePagedRunStmt(h, ctx.name);
  return run;
}

/** The context and handler a `route` reaches (`resolveRoute` in the plan). */
function resolveRoute(
  r: RouteIR,
  byName: Map<string, EnrichedBoundedContextIR>,
): { ctx: EnrichedBoundedContextIR; handler: Handler } | undefined {
  const resolved = resolveRouteHandler(r, byName);
  return resolved ? { ctx: resolved.context, handler: resolved.routed.handler } : undefined;
}

/** The params a route action reads off Phoenix's `params` rather than a JSON
 *  body: each handler param (a `command`/`query` record stands in as its
 *  fields, exactly as the request schema flattens it) that
 *  `routedParamSource` places on the URL or the query string.  Phoenix
 *  delivers each as a binary, and nothing checks it against the type the
 *  route's spec publishes — so the action checks and coerces them
 *  (query-param.ts).  A body param arrives through JSON already typed and is
 *  the RequiredParams / StrictParams plugs' concern. */
function routeQueryParams(r: RouteIR, h: Handler, ctx: EnrichedBoundedContextIR): QueryParam[] {
  const paged = isPagedRun(h);
  return h.params
    .flatMap((p) => requestRecordFor(p.type, ctx)?.fields ?? [p])
    .filter((f) => routedParamSource(f.name, r, paged) !== "body")
    .map((f) => ({ name: f.name, type: f.type }));
}

/** Does any route these apis bind read a query/path param?  Gates the
 *  `ProblemDetails.validation_errors_response/2` responder the param check
 *  answers through — an unused `def` fails `--warnings-as-errors`. */
export function routesHaveCheckedParams(
  routes: readonly RouteIR[],
  contexts: readonly EnrichedBoundedContextIR[],
): boolean {
  const byName = new Map<string, EnrichedBoundedContextIR>(contexts.map((c) => [c.name, c]));
  return routes.some((r) => {
    const resolved = resolveRoute(r, byName);
    return !!resolved && routeQueryParams(r, resolved.handler, resolved.ctx).length > 0;
  });
}

/** Wrap an action body in the query/path param check: a request whose params
 *  are missing or do not parse as their published type answers the
 *  `field-invalid` 422 before the body runs.  No params → the body unchanged. */
function checkRouteParams(
  params: readonly QueryParam[],
  ctx: EnrichedBoundedContextIR,
  body: string,
): string {
  if (params.length === 0) return body;
  return `    case __check_find_params(params, ${queryParamSpecs(params, ctx)}) do
      {:error, param_errors} ->
        ProblemDetails.validation_errors_response(conn, param_errors)

      :ok ->
${body
  .split("\n")
  .map((l) => (l.length > 0 ? `    ${l}` : l))
  .join("\n")}
    end`;
}

/** The `params = Map.merge(params, %{…})` line that hands `run/1` each checked
 *  param as its declared type: a coerced param is replaced by its coerced
 *  value, and an absent optional one is bound to `nil` so `run/1`'s
 *  destructure matches.  "" when no param needs either. */
function normalizeRouteParams(params: readonly QueryParam[]): string {
  const entries = params
    .filter((p) => findParamCoercion(p.type) !== undefined || p.type.kind === "optional")
    .map((p) => `${JSON.stringify(p.name)} => ${findParamRead(p)}`);
  return entries.length > 0 ? `    params = Map.merge(params, %{${entries.join(", ")}})\n` : "";
}

/** True when a handler body performs a by-id or natural-key load (whose miss
 *  `tagGetByIdMiss` tags with its detail) or answers `notFound`, at any depth —
 *  each threads the detail-carrying `{:not_found, detail}` term. */
function handlerLoadsById(h: CommandHandlerIR | QueryHandlerIR): boolean {
  let found = false;
  for (const top of h.statements) {
    walkWorkflowStmtsDeep(top, (st) => {
      if (tagsNotFoundMiss(st)) found = true;
    });
  }
  return found;
}

/** A path param keeps its declared (wire) name, as the derived routes' do: the
 *  handler's `run/1` matches every param — path, query, body — by wire name. */
function phoenixPath(path: string): string {
  return path.replace(/\{(\w+)\}/g, ":$1");
}

/** Emit one `<Api>RoutesController` per served api whose route list is
 *  non-empty: each `route` becomes a `def <snake(handler)>(conn, params)` that
 *  runs the target handler's `run/1` through the shared `respond/2`.  Returns
 *  the `ApiRoute`s to splice into `scope "/api"` (a domain route serves under
 *  the api base); see `routeEntry` below for their order.  A no-op (empty route list) for an api that declares no explicit `route`s. */
export function emitExplicitRoutesController(
  appName: string,
  appModule: string,
  api: Pick<ApiIR, "name" | "routeStatuses">,
  routes: readonly RouteIR[],
  contexts: readonly EnrichedBoundedContextIR[],
  out: Map<string, string>,
  uses: ElixirHelperUses,
  sys?: SystemIR,
  hatchHost?: HatchHost,
  /** The contexts the api exposes: the controller's `serialize/1` clauses
   *  are those contexts' aggregates and projection rows. */
  serializeContexts: readonly EnrichedBoundedContextIR[] = contexts,
): ApiRoute[] {
  if (routes.length === 0) return [];
  const byName = new Map<string, EnrichedBoundedContextIR>(contexts.map((c) => [c.name, c]));
  const webModule = `${appModule}Web`;
  const controller = `${N.type(api.name)}RoutesController`;
  // Every explicit route is a DOMAIN route, spliced into `scope "/api"`.  An
  // ordinary one goes `first`, ahead of the derived aggregate routes it may
  // out-specify.  One that takes over a derived slot (the derived surface
  // yields it — `_api/explicit-route-mount.ts`) goes where the derived route
  // would have: after the derived static finds, because Phoenix matches in
  // registration order and `GET /orders/:order_id` registered first would
  // swallow `GET /orders/by_status`.
  const routeEntry = (
    r: RouteIR,
    action: string,
    handler?: CommandHandlerIR | QueryHandlerIR,
    handlerCtx?: EnrichedBoundedContextIR,
  ): ApiRoute => ({
    method: r.method.toLowerCase() as ApiRoute["method"],
    path: phoenixPath(r.path),
    controller,
    action: `:${action}`,
    ...(claimsDerivedSlot(r, contexts) ? {} : { first: true }),
    ...(handler &&
    handlerCtx &&
    ["POST", "PUT", "PATCH"].includes(r.method.toUpperCase()) &&
    !routeReadsBody(r, handler, handlerCtx)
      ? { bodyless: true as const }
      : {}),
  });
  const apiRoutes: ApiRoute[] = [];
  const actions: string[] = [];
  // Every query/path param an action checks — one helper set per controller.
  const checkedParams: ScopedQueryParam[] = [];
  // Set when any route is a paged-run queryHandler — the controller then carries
  // a `page_param/3` coercion helper (Phoenix delivers query params as strings).
  let hasPaged = false;
  // action → the BODY keys its request must carry (RS-39): each param's wire
  // key — a command/query record's fields stand in for the record, exactly as
  // the request schema flattens them — minus the route's own `{tokens}`.
  const requiredBodyKeys = new Map<string, string[]>();
  const strictBodyKeys = new Map<string, StrictIngressField[]>();
  const patchRequiredKeys = new Map<string, string[]>();
  // Set when a routed handler loads through `getById` (its miss carries a
  // detail — see `tagGetByIdMiss`), and when one returns nothing (204).
  let loadsById = false;
  let hasVoid = false;
  // Set when a routed handler is a creating one (`201 { id }`).
  let hasIdBody = false;
  // Routed handlers answering an expected failure (`T or E`).
  const entries: { r: EntryResult; ctx: EnrichedBoundedContextIR }[] = [];
  // Set when a route reads the client's `If-Match` (the controller then carries
  // the header parser and the 409 arm naming the row).
  let readsIfMatchRoute = false;
  // A handler routed at several paths gets one action per route (`settle_order`,
  // `settle_order_2`), so each route documents and answers as its own action.
  const routedHandlers = new Map<string, number>();
  for (const r of routes) {
    const resolved = resolveRoute(r, byName);
    if (!resolved) continue;
    const { ctx, handler } = resolved;
    const base = N.stem(handler.name);
    const seen = (routedHandlers.get(base) ?? 0) + 1;
    routedHandlers.set(base, seen);
    const action = seen === 1 ? base : `${base}_${seen}`;
    const queryParams = routeQueryParams(r, handler, ctx);
    checkedParams.push(...queryParams.map((param) => ({ param, ctx })));
    // paged-run queryHandler: call the aggregate context's synthesized paged FIND
    // (`contextFindFn`) directly with the criterion params + page/pageSize/sort/dir
    // (coerced), then render the `{items,…}` wire envelope (items serialised).
    if (!handler.extern && handler.returnType && pagedReturn(handler.returnType)) {
      hasPaged = true;
      const run = pagedRunStmt(handler, ctx);
      // The whole collection pages through the context's own list read
      // (`list_<agg>s`, the one the derived index calls).
      const ctxFn = pagedRunReadsList(run)
        ? `${appModule}.${N.type(ctx.name)}.list_${N.stem(run.aggName)}s`
        : `${appModule}.${N.type(ctx.name)}.${contextFindFn(ctx, pagedRunFindName(run), run.aggName)}`;
      // Each criterion param is read coerced to its declared type (checked
      // first, below) — the paged FIND over a document carrier filters in
      // memory, where `6 >= "6"` is silently false.
      // A `query` record param binds field by field (`routedParamBindings`), so
      // the criterion's `query.rgn` reads the bound field off `params`.
      const slotReads = Object.fromEntries(
        routedParamBindings(r, handler, ctx)
          .flatMap((b) => b.slots)
          .map((s) => [s.name, findParamRead(s)]),
      );
      const records = recordParamNames(handler, ctx);
      const critArgs =
        records.size === 0
          ? handler.params.map((p) => findParamRead(p))
          : pagedRunArgs(run).map((a) =>
              renderExpr(a, {
                thisName: "record",
                contextModule: `${appModule}.${N.type(ctx.name)}`,
                recordParams: records,
                paramRenames: {
                  ...Object.fromEntries(handler.params.map((p) => [p.name, findParamRead(p)])),
                  ...slotReads,
                },
              }),
            );
      // The paged FIND takes the trailing `current_user` when its read is
      // principal-scoped (the same predicate as its context defdelegate); a
      // call that leaves it at the `nil` default scopes to no rows.
      const runAgg = ctx.aggregates.find((a) => a.name === run.aggName);
      const runFind = (ctx.repositories ?? [])
        .find((rp) => rp.aggregateName === run.aggName)
        ?.finds.find((f) => f.name === pagedRunFindName(run));
      const findTakesActor =
        (runAgg ? aggregateUsesPrincipalContextFilter(runAgg) : false) ||
        (runFind ? findUsesPrincipal(runFind) : false);
      const callArgs = [
        ...critArgs,
        // Bound by the `with` clauses below (page-param.ts) — an out-of-range
        // window 422s here instead of being clamped past the published bounds.
        ...PAGE_CALL_ARGS,
        `Map.get(params, "sort", ${JSON.stringify(pagedRunSortDefault(handler, ctx))})`,
        `Map.get(params, "dir", "asc")`,
        ...(findTakesActor ? ["Map.get(conn.assigns, :current_user)"] : []),
      ];
      const read = `    with ${PAGE_WITH_CLAUSES.join(",\n         ")},
         {:ok, result} <-
           ${ctxFn}(
             ${callArgs.join(",\n             ")}
           ) do
      json(conn, %{result | items: Enum.map(result.items, &serialize/1)})
${pagingElseArm("ProblemDetails", "    ")}
    end`;
      // The handler's `requires` gates (`pagedHandler(requires:)` splices one)
      // — each a 403 ProblemDetails before the read: the gate's source in the
      // log, the constant detail and `problem.forbidden` on the wire, as on the
      // other four backends.
      const gates = pagedRunGates(handler);
      if (gates.length === 0) {
        actions.push(
          `  def ${action}(conn, params) do\n${checkRouteParams(queryParams, ctx, read)}\n  end`,
        );
      } else {
        const gateCtx: RenderCtx = {
          thisName: "record",
          contextModule: `${appModule}.${N.type(ctx.name)}`,
          paramRenames: Object.fromEntries(handler.params.map((p) => [p.name, findParamRead(p)])),
        };
        const arms = gates.map(
          (g) =>
            `      not (${renderExpr(g.expr, gateCtx)}) ->\n        ${denialResponse(
              "forbidden",
              JSON.stringify(denialMessage(g)),
              denialOverrides(ctx),
            )}\n`,
        );
        // The read nests one `cond` arm deeper.
        const nestedRead = read
          .split("\n")
          .map((l) => (l.length > 0 ? `    ${l}` : l))
          .join("\n");
        const gated = [
          pagedRunGatesUseCurrentUser(handler)
            ? "    current_user = Map.get(conn.assigns, :current_user)\n"
            : null,
          "    cond do",
          ...arms,
          "      true ->",
          nestedRead,
          "    end",
        ]
          .filter((l): l is string => l !== null)
          .join("\n");
        actions.push(
          `  def ${action}(conn, params) do\n${checkRouteParams(queryParams, ctx, gated)}\n  end`,
        );
      }
      apiRoutes.push(routeEntry(r, action));
      continue;
    }
    if (!handler.extern) {
      if (handlerLoadsById(handler) || routedAbsenceAnswers404(handler, ctx)) loadsById = true;
      if (!handler.returnType) hasVoid = true;
    }
    const handlerMod = `${appModule}.${areaNamespace(N.type(ctx.name), "handlers")}.${N.type(handler.name)}`;
    if (["POST", "PUT", "PATCH"].includes(r.method.toUpperCase())) {
      const routeTokens = new Set([...r.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
      const slots = handler.params.flatMap((p) => requestRecordFor(p.type, ctx)?.fields ?? [p]);
      // A merge-patch field may be left out, but not nulled when it is required.
      const patched = handlerPatchedFields(ctx, handler);
      requiredBodyKeys.set(
        action,
        requiredWireParams(slots.filter((f) => !routeTokens.has(f.name) && !patched.has(f.name))),
      );
      patchRequiredKeys.set(
        action,
        requiredWireParams(slots.filter((f) => !routeTokens.has(f.name) && patched.has(f.name))),
      );
      strictBodyKeys.set(
        action,
        strictIngressFields(slots.filter((f) => !routeTokens.has(f.name))),
      );
    }
    const entry = handler.extern ? undefined : entryResult(handler);
    // The route reads `If-Match` where its handler compares the loaded version
    // (`routeConcurrency`) and lays the parsed tag over the request map.
    const readsExpected = !!routeConcurrency(r, ctx, handler)?.readsIfMatch;
    if (readsExpected) readsIfMatchRoute = true;
    const requestMap = readsExpected
      ? `Map.put(params, ${JSON.stringify(EXPECTED_VERSION_PARAM)}, expected_version)`
      : "params";
    const runArgs = handlerTakesActor(handler, ctx, hatchHost)
      ? `${requestMap}, Map.get(conn.assigns, :current_user)`
      : requestMap;
    if (entry) entries.push({ r: entry, ctx });
    // A record-dispatched handler is called through its context's `Dispatch`.
    const record = elixirDispatchRecord(handler, ctx);
    const callee = record
      ? `${appModule}.${N.type(ctx.name)}.Dispatch.${elixirDispatchFn(record)}`
      : `${handlerMod}.run`;
    const ok = routeSuccess(api, r, handler);
    const idBody = ok.body === "id-object";
    if (idBody) hasIdBody = true;
    const responder = entry ? "respond_entry" : "respond";
    const answer = idBody
      ? `respond_id(conn, ${callee}(${runArgs}), ${ok.status})`
      : `${responder}(conn, ${callee}(${runArgs}))`;
    const call = `${normalizeRouteParams(queryParams)}${readsExpected ? EXPECTED_VERSION_BIND : ""}    ${answer}`;
    actions.push(`  def ${action}(conn, params) do
${checkRouteParams(queryParams, ctx, call)}
  end`);
    apiRoutes.push(routeEntry(r, action, handler, ctx));
  }
  if (actions.length === 0) return [];

  // A handler's `{:ok, result}` is frequently a loaded/saved aggregate struct —
  // project it through that aggregate's `wireShape` (camelCase keys, no
  // `inserted_at`), the same wire the aggregate's own REST controller serves.
  // The `is_list` arm stays FIRST (a list is not a struct, but the clause must
  // precede the struct heads to read as the collection projection it is) and the
  // raw-struct `%_{}` clause stays behind them for a non-aggregate struct.
  const serializeBlock = renderControllerSerialize(
    appModule,
    serializeContexts,
    [
      "  # A collection result (a find handler declaring an Agg-Response array, whose",
      "  # body returns the raw entity list) projects each element — an Ecto schema",
      "  # struct is not Jason-encodable as-is, so a bare list would 500 on encode.",
      "  defp serialize(list) when is_list(list), do: Enum.map(list, &serialize/1)",
      // A folded projection row goes out as its wire map, the one the
      // projection's read routes serve.
      ...serializeContexts.flatMap((c) =>
        c.projections
          .filter(isMaterializedProjection)
          .map(
            (p) =>
              `  defp serialize(%${projectionRowModule(`${appModule}.${N.type(c.name)}`, p)}{} = row), do: ${projectionReadsModule(`${appModule}.${N.type(c.name)}`)}.${projectionWireFn(p)}(row)`,
          ),
      ),
    ],
    sys,
  );

  out.set(
    apiFile(appName, api.name, `${N.stem(api.name)}_routes_controller.ex`),
    `# Auto-generated.
defmodule ${apiModule(webModule, api.name, controller)} do
  use ${webModule}, :controller
  alias ${webPlatformModule(webModule, "ProblemDetails")}

  @moduledoc """
  HTTP entry points for the explicit \`route ... -> <Ctx>.<Handler>\` bindings
  of api \`${api.name}\`.
  """
${renderRequiredParamsPlug(requiredBodyKeys)}${renderPatchNullPlug(patchRequiredKeys)}${renderStrictParamsPlug(strictBodyKeys, uses)}
${actions.join("\n\n")}

${
  hasIdBody
    ? `  # A handler whose result is an aggregate id answers \`{"id": …}\` at the
  # route's status; its failures take the shared error clauses.
  def respond_id(conn, {:ok, id}, status) do
    conn
    |> put_status(status)
    |> json(%{id: id})
  end

  def respond_id(conn, other, _status), do: respond(conn, other)

`
    : ""
}  # Shared result handler.  Each handler's run/1 result flows through here;
  # keeping the dispatch in one multi-clause function (rather than a case
  # inlined per action) keeps Elixir 1.18's type checker from narrowing the
  # scrutinee to a single handler's exact result shape and flagging the error
  # branches that handler can't produce.
  # The handler's value crosses the wire UNWRAPPED (M-T6.73).  This used to send
  # \`%{result: ...}\`, so \`POST /api/echo/hi\` answered \`{"result":"hi"}\` where node
  # — the oracle the behavioural goldens are captured from — answers \`"hi"\`.  It
  # was invisible until the route moved under \`/api\`: before that every request
  # to it 404'd, so no caller ever saw the body.
${
  hasVoid
    ? `  # A handler with no return type closes its body with \`{:ok, :ok}\` and answers
  # 204 with an empty body, like the other four backends — not \`200 "ok"\`.
  def respond(conn, {:ok, :ok}), do: send_resp(conn, 204, "")

`
    : ""
}  def respond(conn, {:ok, result}) do
    conn
    |> put_status(200)
    |> json(serialize(result))
  end

  def respond(conn, {:error, %Ecto.Changeset{} = changeset}),
    do: ProblemDetails.validation_error_response(conn, changeset)

${
  readsIfMatchRoute
    ? `  def respond(conn, {:error, {:conflict, kind, id}}),
    do: ProblemDetails.conflict_response(conn, kind, id)

`
    : ""
}${respondErrorTail(
  "respond",
  "  ",
  contexts[0] ? denialOverrides(contexts[0]) : undefined,
  contextsHaveWireDenials(contexts),
  false,
  loadsById,
  contexts.some((c) => aggregatesNeedConcurrency(c.aggregates)),
  contexts.some((c) => c.aggregates.some((a) => (a.operations ?? []).some(opHasWhenGate))),
)}

${
  entries.length > 0
    ? `  # An expected-failure handler (\`T or E\`) answers 200 with the tagged
  # success value and an \`error\` variant at its mapped status (its
  # transaction already rolled back).
${renderEntryResponders("respond_entry", "respond", entries)}

${[...entrySerializers(entries).values()].join("\n\n")}
${entries.some((e) => e.r.arms.some((a) => a.kind === "error")) ? `\n${renderProblemVariantHelper()}\n` : ""}
`
    : ""
}${serializeBlock.clauses}${
  hasPaged
    ? `
${PAGE_PARAM_HELPER}`
    : ""
}${renderQueryParamHelpers(checkedParams)}${serializeBlock.helpers}${readsIfMatchRoute ? expectedVersionHelper(appModule) : ""}
end
`,
  );
  return apiRoutes;
}
