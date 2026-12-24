// A workflow's command route.

import { renderHonoStoreLogCall } from "../../../../generator/_obs/render-hono.js";
import { opUnionResponses } from "../../../../generator/_payload/union-wire.js";
import {
  camelId,
  DOMAIN_NAMES,
  opWorkflow,
  SCHEMA_NAMES,
} from "../../../../generator/_symbols/plan.js";
import { statementSubRegions } from "../../../../generator/_trace/sourcemap.js";
import {
  commandCreateCorrelationParam,
  commandCreateKeyParam,
} from "../../../../generator/_workflow/create-state.js";
import {
  type PostBodyLeaves,
  renderPostBody,
  splitPostBody,
} from "../../../../generator/_workflow/post-body.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import type { OpFragment } from "../../../../generator/typescript/emit/aggregate.js";
import { authModule } from "../../../../generator/typescript/layout.js";
import { openRepository } from "../../../../generator/typescript/open-repository.js";
import { ownHandle } from "../../../../generator/typescript/own-handle.js";
import { renderTsExpr, renderTsType } from "../../../../generator/typescript/render-expr.js";
import { renderTsStatements } from "../../../../generator/typescript/render-stmt.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { branchAnswer } from "../../../../ir/plan/branch-answer.js";
import { crossOrgEmits } from "../../../../ir/plan/cross-org-emit.js";
import { apiCallSteps } from "../../../../ir/plan/effect-key.js";
import { bodyCallGatesUseCurrentUser, bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import {
  bodyIsolation,
  byIdLoadScope,
  commandCreateReturnsSelf,
  workflowNeedsCurrentUser,
  workflowRouteErrorStatuses,
  workflowStartKey,
  workflowWritePoint,
} from "../../../../ir/plan/index.js";
import {
  workflowRequestParams,
  workflowStartRecord,
} from "../../../../ir/plan/workflow-request.js";
import type { WorkflowStart } from "../../../../ir/plan/workflow-start.js";
import type {
  EnrichedBoundedContextIR,
  ExprIR,
  IsolationLevel,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import { commandBodyOptional } from "../../../../ir/util/command-body.js";
import { bodyCreatesNeedCurrentUser } from "../../../../ir/util/op-gates.js";
import { workflowEmits } from "../../../../ir/util/walk.js";
import { reasonPhrase } from "../../../../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
  workflowRunPath,
} from "../../../../ir/util/workflow-command-route.js";
import { facadeCreate } from "../../../../ir/util/workflow-own-state.js";
import { writeScopeContext } from "../../../../ir/util/write-scope-guards.js";
import { plural, workflowFnCamel } from "../../../../util/naming.js";
import { commandMiddlewareLines } from "../command-entry.js";
import { requestKeyBase } from "../effect-key-builder.js";
import { answerEmptyLine, answerLines, answerSchema, refusalAnswers } from "../handler-answer.js";
import { txWrapperCall, wireToDomainExpr, zodForResponse } from "../routes-builder.js";
import {
  crossesDatabase,
  type SendRendering,
  type SentRecord,
  sendKeyLines,
} from "../workflow-send-builder.js";
import { openWorkflowRun, workflowStateType } from "../workflow-store-builder.js";
import { countedEntryLines } from "./counted.js";
import {
  entryErrorTest,
  entryResultLines,
  serializedResult,
  taggedEntryValue,
  workflowResultTs,
} from "./exits.js";
import {
  announceInstance,
  bodySends,
  collectReposForWorkflow,
  dispatchWorkflowEvents,
  limitReadsUser,
  mergeReadRepoRepos,
  NO_CROSS_ORG,
  principalBinding,
  RUN_SCOPE,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  type StartDispatch,
  sendsNeedUser,
  transactionOpts,
  wfDbType,
} from "./shared.js";
import { allocateLiteral, runScopeLines } from "./state.js";
import { carriedLetLines, honoWorkflowStmtTarget } from "./statements.js";

/** True when the start's create takes its record whole (`create(cmd: X)`),
 *  not its fields as parameters (an implicit `Start<W>`). */
export function startTakesRecord(start: WorkflowStart): boolean {
  const only = start.create.params.length === 1 ? start.create.params[0] : undefined;
  return only?.type.kind === "entity" && only.type.name === start.record;
}

/** Every statement list a workflow renders into this file: each `create`
 *  (command- AND event-triggered — `wf.statements` is only a facade over the
 *  primary) and each `on(e)` reactor. */
/** The statements of a workflow's command bodies. */
export function createBodyStmts(wf: WorkflowIR): WorkflowStmtIR[] {
  const creates = wf.creates ?? [];
  return creates.length > 0 ? creates.flatMap((c) => c.statements) : wf.statements;
}

// Emit a workflow's `function` helpers as module-scoped, workflow-namespaced
// functions.  Pure over params (the IR validators reject `this` + impurity), so
// a plain `renderTsExpr` / `renderTsStatements` with the default `this`-context
// renders the body safely.  Both the expression form and the pure block form
// (domain-services.md rev. 4) are supported — same shape the aggregate emitter uses.
export function emitWorkflowFnHelpers(wf: WorkflowIR): string[] {
  const out: string[] = [];
  for (const fn of wf.functions ?? []) {
    const params = fn.params
      .map((p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${renderTsType(p.type)}`)
      .join(", ");
    const name = workflowFnCamel(wf.name, fn.name);
    const head = `function ${name}(${params}): ${renderTsType(fn.returnType)}`;
    if ("expr" in fn.body) {
      out.push(`${head} { return ${renderTsExpr(fn.body.expr)}; }`);
    } else {
      out.push(`${head} {`, renderTsStatements(fn.body.stmts), `}`);
    }
  }
  return out;
}

export function emitWorkflowRoute(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  /** The published request-component name — resolved over the WHOLE context by
   *  `buildWorkflowsFile`, because a collision is a per-document property (F-026). */
  reqName: string,
  /** Source-map (workflow-body statement regions) — when passed,
   *  pushes ONE `OpFragment` covering this route's workflow-body chunk list.
   *  `http/workflows.ts` is a POOLED file (every workflow + reactor shares
   *  it), so it never gets a whole-file region — only these fragment-only
   *  statement regions (mirroring the Elixir pooled-file precedent: pooled
   *  files stay unmapped at the whole-file grain, but a fragment anchors by
   *  exact text regardless of what else shares the file). */
  opFragments?: OpFragment[],
  /** `persistence: mikroorm` — the saga row this route load-or-allocates is
   *  the Row ENTITY class (F58). */
  usingMikro = false,
  resolveIsolation: (wf: WorkflowIR) => IsolationLevel | undefined = (wf) =>
    bodyIsolation({ kind: "workflow", wf }).level,
  records: ReadonlyMap<string, SentRecord> = new Map(),
  /** The context that declares the workflow, where `ctx` pools several. */
  home: string = ctx.name,
  durable?: ReadonlySet<string>,
  /** Render the body as the `dispatch<Record>` function a record whose one
   *  catcher is this create starts the workflow through, not as the route. */
  dispatch?: StartDispatch,
  /** The workflow's database, on a deployable with several: a dispatch takes
   *  its handle through `onDatabase` at entry. */
  database?: string,
  /** Its tenancy decides the body's cross-tenant emits, its contexts the name
   *  the body's effect keys are told apart by. */
  sys?: SystemIR,
  /** A ui listens to this workflow's completion notice. */
  announced = false,
  /** The principal's member naming its tenant (`runScopeLines`). */
  tenantMember?: string,
  /** A named create routed beside the workflow's own start (`commandStarts`). */
  beside?: string,
): string[] {
  // The body's emits that raise their event across tenants (`crossOrgEmits`).
  const routeCrossOrg = sys ? crossOrgEmits(sys, wf.statements) : NO_CROSS_ORG;
  const out: string[] = [];
  if (dispatch) {
    out.push(
      `export async function ${dispatch.fn}(${database === undefined ? "db" : "__given"}: ${wfDbType(usingMikro)}, events: ${TT.DomainEventDispatcher}, __record: ${dispatch.recordTs}${dispatch.usesUser ? `, __currentUser?: import("${authModule("user-types")}").User` : ""}${facadeCreate(wf)?.rateLimit ? ", __entry = false" : ""}) {`,
    );
    if (database !== undefined) out.push(`  const db = ${ownHandle(database, "__given")};`);
  }
  // `create(…): T { … return <expr> }` — the route answers 200 with the value
  // (the commandHandler twin); no declared result keeps the 204, byte-identical.
  const result = commandCreateResult(wf);
  // An expected-failure result (`T or E`): 200 declares the success arms and
  // each error arm's status its problem body, as on an operation route.
  const er = commandCreateEntryResult(wf);
  const split =
    er && result?.type.kind === "union" ? opUnionResponses(result.type.variants, ctx) : null;
  if (!dispatch) {
    out.push(`app.openapi(`);
    out.push(`  createRoute({`);
    out.push(`    method: "post",`);
    out.push(`    path: "${workflowRunPath(wf).slice("/workflows".length)}",`);
    out.push(`    tags: ["workflows"],`);
    out.push(`    operationId: "${camelId(opWorkflow(wf.name, beside))}",`);
    out.push(
      ...commandMiddlewareLines(
        ctx,
        { kind: "workflowStart", owner: { workflow: wf.name } },
        "    ",
        resolveIsolation(wf),
      ),
    );
    out.push(`    request: {`);
    // RS-39 — a workflow started with no input has an optional body.
    out.push(
      `      body: { content: { "application/json": { schema: ${reqName} } }${commandBodyOptional(workflowRequestParams(wf, ctx)) ? ", required: false" : ""} },`,
    );
    out.push(`    },`);
    out.push(`    responses: {`);
    if (result && split) {
      out.push(
        `      200: { description: "OK", content: { "application/json": { schema: ${answerSchema(split.successName, result.type, ctx)} } } },`,
      );
      for (const s of split.errorStatuses) {
        out.push(
          `      ${s.status}: { description: ${JSON.stringify(reasonPhrase(s.status))}, content: { "application/problem+json": { schema: z.union([${T.ProblemDetails}, ${s.arms.map((a) => a.problemName).join(", ")}]) } } },`,
        );
      }
    } else if (result && commandCreateReturnsSelf(wf)) {
      out.push(
        `      200: { description: "OK", content: { "application/json": { schema: ${answerSchema(SCHEMA_NAMES.instanceResponse(wf.name), result.type, ctx)} } } },`,
      );
    } else if (result) {
      out.push(
        `      200: { description: "OK", content: { "application/json": { schema: ${answerSchema(zodForResponse(result.type, false), result.type, ctx)} } } },`,
      );
    } else {
      out.push(`      204: { description: "No content" },`);
    }
    // The declared non-2xx set is the plan's (`workflowRouteErrorStatuses`); a
    // status an error arm answers is declared once, above, with the arm's
    // problem body.  Only the line idiom is Hono's.
    const armStatuses = new Set(split?.errorStatuses.map((s) => s.status) ?? []);
    for (const s of workflowRouteErrorStatuses(wf, ctx)) {
      if (armStatuses.has(s)) continue;
      out.push(
        `      ${s}: { description: ${JSON.stringify(reasonPhrase(s))}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`,
      );
    }
    out.push(`    },`);
    out.push(`  }),`);
    out.push(`  async (__c) => {`);
    // A foreign Content-Type SKIPS hono's zod body validator, leaving `body`
    // undefined for the param bindings below — refuse it explicitly with the
    // declared 415 instead (schemathesis F1).
    out.push(`    requireJsonContentType(__c);`);
    out.push(`    const body = __c.req.valid("json");`);
  }
  // Workflow narrative — `workflow_started` at the command-route entry; the
  // shared catalog identity (field `workflow`) means a dashboard pivots on one
  // event name across every backend.  ALS-backed (`renderHonoStoreLogCall`)
  // since the handler param is `__c`, not the `c` the per-request renderer
  // hardcodes; the request-bound child logger still resolves via ALS.
  out.push(`    ${renderHonoStoreLogCall("workflowStarted", `workflow: "${wf.name}"`)}`);
  // The name this run is announced under, parked on the request context so the
  // file's single `onError` can close the narrative with `workflow_failed`
  // whichever arm answers (see the `failedWorkflow` read there).  One
  // `onError` serves every command + instance-read route in the file, so it
  // cannot close over `wf` — and an instance READ is not a run, which is why
  // only the command route sets this.  Typed by the emitted
  // `ContextVariableMap` augmentation in `obs/log.ts`.
  if (!dispatch) out.push(`    __c.set("workflow", ${JSON.stringify(wf.name)});`);
  // Param-name → domain expression; precomputed so factory/repo/op-call
  // and emit references all resolve to the wire-converted body field.
  // A record start reads its one parameter from the whole (flat) body.  A
  // dispatch takes the record already in domain values: the record itself
  // when the create takes it whole, else one field per parameter.
  const paramExprs = new Map<string, string>();
  const startRecord = workflowStartRecord(wf, ctx);
  for (const p of wf.params) {
    paramExprs.set(
      p.name,
      !dispatch
        ? wireToDomainExpr(startRecord ? "body" : `body.${p.name}`, p.type, ctx, true)
        : dispatch.whole === p.name
          ? "__record"
          : `__record.${p.name}`,
    );
  }
  // Map param names to local consts at the top of the route handler.
  // Avoids re-computing brand conversions on every reference.
  for (const p of wf.params) {
    out.push(`    const ${DOMAIN_NAMES.ts.binding(p.name)} = ${paramExprs.get(p.name)};`);
  }
  // Bind the request-scoped current user when the workflow body
  // references `currentUser` (in a guard / precondition / expr).  The
  // renderer emits the bare token `currentUser`; without this binding
  // it's an unbound identifier and the handler throws a ReferenceError
  // (→ 500) before a `requires` guard can deny (→ 403).  Mirrors the
  // per-operation route binding in routes-builder and the .NET handler's
  // `var currentUser = _currentUser.User`.  `auth: required` on the
  // deployable is validated upstream, so the value is present.
  // The binding is also required when the workflow calls a currentUser-gated
  // operation — the op's method signature takes a trailing `currentUser`
  // argument that the op-call renderer threads through (see the `op-call`
  // case), so `currentUser` must be in scope even if the workflow body
  // itself never names it.
  const limit = facadeCreate(wf)?.rateLimit;
  if (
    limitReadsUser(wf) ||
    workflowNeedsCurrentUser(wf, ctx) ||
    bodyCallGatesUseCurrentUser(wf.statements, ctx, "start") ||
    bodyCreatesNeedCurrentUser(wf.statements, ctx) ||
    sendsNeedUser(wf.statements, records)
  ) {
    out.push(
      dispatch
        ? `    const currentUser = __currentUser as import("${authModule("user-types")}").User;`
        : principalBinding({ reaction: false }, "    "),
    );
  }
  const counted = countedEntryLines({ ...wf, limits: limit ? [limit] : [] }, ctx, {
    paramExprs,
    door: "start",
    crossOrg: routeCrossOrg,
    principal: true,
    inDispatch: !!dispatch,
  });
  out.push(...counted.lines);
  // Repos used by this workflow.  Construct on the request `db` for
  // non-transactional; deferred construction inside the tx callback
  // for transactional.  Includes the read-repo repos any `reading`-tier
  // domain-service call needs (domain-services.md rev. 4): the workflow
  // constructs `new <Agg>Repository(...)` for them so the service is handed a
  // live handle even when the workflow body never reads that repo itself.
  const reposNeeded = mergeReadRepoRepos(collectReposForWorkflow(wf), wf, ctx);
  const handleOf = repoHandles([wf.statements], wf.params);
  // A body that re-checks a held row's write scope runs in one transaction,
  // so a row outside the scope fails the whole command and rolls back the
  // rows it already changed.
  const writeScope = writeScopeContext(wf.statements, ctx);
  const hasEmit = workflowEmits(wf.statements).length > 0;
  if (hasEmit) {
    out.push(`    const workflowEvents: Events.DomainEvent[] = [];`);
  }
  // F58 — a state-bearing workflow's COMMAND route must load-or-allocate the
  // same persisted saga row its event-triggered starter does (`emitHandlerFn`),
  // and render the body against it.  Without this the body's own-state writes
  // rendered `this.<field>` inside an arrow function (TS2683) and the
  // correlation row was never created, so a later `on` reactor for the same key
  // logged `event_unrouted` forever.  The key is the create param that
  // name-matches the correlation field — the command-side twin of the reactor's
  // omitted-`by` rule.  Stateless / event-sourced / key-less workflows keep the
  // `this` receiver and emit nothing here (byte-identical).
  const corrParam = commandCreateCorrelationParam(wf);
  // An event-sourced start addresses its stream the same way: it folds what
  // the stream holds into `state` and appends the events it folds.
  const streamParam = wf.eventSourced ? commandCreateKeyParam(wf) : undefined;
  const wfThis = corrParam || streamParam ? "state" : "this";
  // aggregate name → its repo variable, so an aggregate answer reads its row
  // back through the repo (`repo.toWire(agg)`).
  const repoVarByAgg = new Map(reposNeeded.map((r) => [r.aggName, handleOf(r.repoName)]));
  const bi = "    ";
  // The result is computed where the body's lets are in scope (inside the
  // transaction callback) and serialized after it completes — so a transactional workflow's
  // value is read inside the tx and sent after commit.  `!`: assigned in a callback TS's flow analysis cannot see into.
  if (result) out.push(`    let workflowResult!: ${workflowResultTs(wf, result.type, er, ctx)};`);
  const renderValue = (e: ExprIR) =>
    renderExprWithParams(e, paramExprs, wfThis, readScopeOf(ctx, handleOf));
  const resultAssign = (ind: string): string[] =>
    er
      ? [
          ...entryResultLines(er, renderValue, ind, (leaf, rendered, pad) => [
            `${pad}workflowResult = ${taggedEntryValue(leaf, rendered, repoVarByAgg)};`,
            // An error rolls the whole command back: it leaves the transaction by
            // throwing the request's rollback marker.
            ...(leaf.arm.kind === "error" ? [`${pad}throw __rollback;`] : []),
          ]),
        ]
      : result
        ? [
            `${ind}workflowResult = ${commandCreateReturnsSelf(wf) ? "state" : renderValue(result.value)};`,
          ]
        : [];
  // The body's one write point (`workflowWritePoint`): a `transactional`
  // workflow holds its transaction from the first read; a body that sends a
  // command opens it at that send; any other body writes in one short
  // transaction at its end.
  const writePoint = workflowWritePoint(
    wf,
    ctx,
    undefined,
    durable,
    (send) => !crossesDatabase(records.get(`${send.context}.${send.record}`), database),
  );
  const holdsTx = writePoint.transaction === "held";
  const { opensAt } = writePoint;
  const sendsOn = (inTransaction: boolean) =>
    bodySends(
      wf.statements,
      inTransaction ? { handle: "tx", events: "__deferred" } : { handle: "db", events: "events" },
      records,
      database,
    );
  const sendsOfBody = sendsOn(writePoint.transaction !== "end");
  const keyBase = dispatch
    ? "randomUUID()"
    : requestKeyBase("__c", workflowStartKey(sys, ctx, wf.name, beside));
  // The body's calls to other deployables are keyed under the request's own
  // key, else this execution (`EFFECT_KEY_BASES`).
  if (apiCallSteps(wf.statements).length > 0) out.push(`    beginEffectKeys(${keyBase});`);
  // A send to another database is keyed under the request's own key first
  // (`SEND_EFFECT_KEY_BASES`).
  if (sendsOfBody) out.push(...sendKeyLines(wf.statements, sendsOfBody, keyBase, "    "));
  // Chunked (one lines-array per top-level statement) rather than the
  // pre-flattened `renderWorkflowStmts` — byte-identical either way
  // (`renderWorkflowStmts` IS `chunks.flat()` by construction), but the
  // per-chunk list lets us surface per-statement sub-regions to the caller
  // that owns the recorder + this file's final content (source-map).
  // Both branches render directly at their final indent (no
  // post-hoc re-indent transform like the .NET transactional path), so the
  // chunk texts collected here are already the exact text that lands in
  // `http/workflows.ts`.
  const pushFragment = (stmtChunks: string[][], statements = wf.statements): void => {
    if (!opFragments) return;
    // CAREFUL: `buildWorkflowsFile`'s single call site wraps this function's
    // ENTIRE return value in a uniform +2-space indent
    // (`.map((l) => \`  ${l}\`)`) before it lands in the final file — the
    // fragment text must reflect that FINAL text, so re-apply the identical
    // per-line transform here (mirrors the .NET transactional re-indent).
    const chunkTexts = stmtChunks.map((ls) => ls.map((l) => `  ${l}`).join("\n"));
    if (chunkTexts.length === 0) return;
    opFragments.push({
      fragmentText: chunkTexts.join("\n"),
      subRegions: statementSubRegions(statements, chunkTexts, `${ctx.name}.${wf.name}`),
    });
  };
  // The saga-row load / save run on the SAME handle the body's repositories do
  // (`tx` inside a transactional workflow), so the instance write commits or
  // rolls back with the aggregates it orchestrates.
  if (corrParam || streamParam)
    out.push(...runScopeLines(wf, dispatch ? "send" : "request", tenantMember, "    "));
  const run = (handle: string): string => openWorkflowRun(wf, handle, RUN_SCOPE);
  const streamKey = `${DOMAIN_NAMES.ts.binding(streamParam?.name ?? "")} as string`;
  const stateLoad = (handle: string, ind: string): string[] =>
    corrParam
      ? [
          `${ind}const state: ${workflowStateType(wf)} = (await ${run(handle)}.load(${corrParam.name})) ?? ${allocateLiteral(
            wf,
            ctx,
            { keyExpr: corrParam.name, usingMikro },
          )};`,
        ]
      : streamParam
        ? [`${ind}const { state } = await ${run(handle)}.load(${streamKey});`, `${ind}void state;`]
        : [];
  const stateSave = (handle: string, ind: string): string[] =>
    corrParam
      ? [`${ind}await ${run(handle)}.save(state);`]
      : [`${ind}await ${run(handle)}.append(${streamKey}, workflowEvents);`];
  // An `error` answer leaves the body, and the transaction open at that point,
  // by throwing the request's rollback marker.
  if (er) out.push(`${bi}const __rollback = new Error("expected failure");`);
  // The steps from the write point on, in the plan's order.  The transaction
  // callback closes at the commit; only the spelling of each step is Hono's.  A
  // body that writes at its end opens its transaction after the body.
  const { steps } = writePoint;
  const [inner, outer] = splitPostBody(steps, "commit");
  const [committed, afterFrame] = splitPostBody(outer, "entry-error-answer");
  const inTx = holdsTx;
  const commits = steps.some((st) => st.kind === "commit");
  const endTx = writePoint.transaction === "end" && commits;
  const handle = commits ? "tx" : "db";
  // The body's own indent, and the write point's.
  const bodyInd = inTx ? `${bi}  ` : bi;
  const ind = commits ? `${bi}  ` : bi;
  const isolation = resolveIsolation(wf);
  // The adapter's transaction seam (shared with the audited / provenanced
  // routes): drizzle `db.transaction`, mikroorm `db.transactional` — an
  // EntityManager has no `transaction` (TS2551).
  // Only a `transactional` workflow pins a level (`bodyIsolation`).
  const txOpts = transactionOpts(isolation, usingMikro);
  const caughtRollback = [
    `${bi}} catch (err) {`,
    `${bi}  if (err !== __rollback) throw err;`,
    `${bi}}`,
  ];
  const leaves: PostBodyLeaves = {
    // The commands a body sends save the rows they change and record their
    // history; the body has no row, audit or lineage of its own.
    exitSaves: () => [],
    auditFlush: () => [],
    stateRowSave: () => stateSave(handle, ind),
    provenanceFlush: () => [],
    // A durable workflow emit is owed with the workflow's writes: its outbox
    // row commits with `tx`, and only the remaining events dispatch after.
    durableCapture: () => [
      `${ind}workflowEvents.splice(0, workflowEvents.length, ...((await events.recordDurable?.(workflowEvents, tx)) ?? workflowEvents));`,
    ],
    result: () => resultAssign(ind),
    commit: (st) => [`${bi}}${txOpts});`, ...(st.entry ? caughtRollback : [])],
    // A rolled-back command announces nothing: the buffered aggregate events
    // are dropped with it (and the workflow's own emits, below).
    aggregateEventsFlush: (st) => [
      st.entry && er
        ? `${bi}if (!(${entryErrorTest(er)})) await __deferred.flush();`
        : `${bi}await __deferred.flush();`,
    ],
    // A dispatch hands an error variant back to its caller, which answers it.
    entryErrorAnswer: () => (er && !dispatch ? refusalAnswers(er, ctx, "workflowResult") : []),
    emitDispatch: () => [dispatchWorkflowEvents("    ", routeCrossOrg.size > 0)],
  };
  if (commits && !inTx) {
    // The write point's repositories buffer the operations' events, flushed
    // once its transaction has committed; a throw skips the flush.
    out.push(`${bi}const __deferred = deferredDispatcher(events);`);
  }
  if (inTx) {
    // Aggregate events (an operation's `emit`) drain at each repository
    // `save()`, which here runs on the OUTER `tx` — its own
    // `this.db.transaction` is only a savepoint, so a per-save dispatch would
    // announce writes a later statement rolls back (banking-eval B-04).  Hand
    // every repository a buffering dispatcher and flush it only once the
    // workflow transaction has committed; a throw skips the flush, so a
    // rollback discards the buffer.  Durable capture (`recordDurable`) is
    // delegated straight through, so the outbox row still commits with `tx`.
    out.push(`${bi}const __deferred = deferredDispatcher(events);`);
  }
  // The `try` spans the body, so a `fail` before the transaction opens leaves
  // through the same catch.
  if (er) out.push(`${bi}try {`);
  if (inTx) out.push(`${bi}await ${txWrapperCall(usingMikro)}`);
  for (const r of reposNeeded) {
    const stem = handleOf(r.repoName);
    if (inTx) {
      out.push(
        `${bodyInd}const ${stem} = ${openRepository(`${r.aggName}Repository`, "tx", "__deferred")};`,
      );
    } else {
      out.push(
        `${bodyInd}const ${stem} = ${openRepository(`${r.aggName}Repository`, "db", "events")};`,
      );
    }
  }
  out.push(...stateLoad(inTx ? "tx" : "db", bodyInd));
  const branches = branchAnswer(wf.statements, result?.value);
  const carried = carriedLetLines(branches, ctx.payloads, bodyInd);
  out.push(...carried.head);
  const renderBody = (on: "db" | "tx", sends: SendRendering | undefined, pad: string) => {
    const chunks = renderWorkflowStmtChunks(
      wf.statements,
      honoWorkflowStmtTarget(
        ctx,
        bodyGatePlan(wf.statements, ctx, "start"),
        paramExprs,
        byIdLoadScope(wf, ctx),
        on,
        wfThis,
        writeScope,
        sends,
        true,
        routeCrossOrg,
        handleOf,
        undefined,
        branches,
      ),
      pad,
    );
    return chunks.map((chunk, i) => (i < counted.gates ? [] : chunk));
  };
  // A `from-send` body runs its statements up to `opensAt` on the request's
  // handle and the rest inside the transaction.
  const reads = opensAt === undefined ? [] : renderBody("db", sendsOn(false), bi).slice(0, opensAt);
  const body = renderBody(handle, sendsOfBody, opensAt === undefined ? bodyInd : ind);
  const stmtChunks = [...reads, ...body.slice(reads.length)];
  // The transaction a body opens after its reads binds the repositories the
  // rest of it uses over its own handle; the names shadow the request's.
  const openLate = (used: readonly string[]): string[] => [
    `${bi}await ${txWrapperCall(usingMikro)}`,
    ...reposNeeded
      .filter((r) => used.includes(handleOf(r.repoName)))
      .map(
        (r) =>
          `${ind}const ${handleOf(r.repoName)} = ${openRepository(`${r.aggName}Repository`, "tx", "__deferred")};`,
      ),
  ];
  // An aggregate answer reads the saved row back, over the same transaction.
  const answerRepos = (er?.arms ?? []).flatMap((a) =>
    a.kind === "aggregate" ? [repoVarByAgg.get(a.name) ?? handleOf(plural(a.name))] : [],
  );
  if (opensAt === undefined) {
    out.push(...stmtChunks.flat());
  } else {
    const rest = body.slice(opensAt).flat();
    const used = reposNeeded
      .map((r) => handleOf(r.repoName))
      .filter((stem) => rest.some((l) => new RegExp(`\\b${stem}\\b`).test(l)));
    out.push(...reads.flat(), ...openLate([...used, ...answerRepos]), ...rest);
  }
  out.push(...carried.tail);
  // The transaction opens between the reads and the rest, so each half is its
  // own contiguous text.
  if (!dispatch) {
    // Gates that ran ahead of a count are not part of either.
    const from = counted.gates;
    const mid = Math.max(from, reads.length);
    pushFragment(stmtChunks.slice(from, mid), wf.statements.slice(from, mid));
    pushFragment(stmtChunks.slice(mid), wf.statements.slice(mid));
  }
  if (endTx) {
    // The write point: one short transaction for the state row and the outbox.
    out.push(...openLate(answerRepos));
  }
  out.push(...renderPostBody(inner, leaves));
  out.push(...renderPostBody(committed, leaves));
  if (er && !commits) out.push(...caughtRollback);
  out.push(...renderPostBody(afterFrame, leaves));
  // `workflow_completed` on the success path — emits / a thrown guard / a domain
  // error short-circuit before reaching here, so the line fires only when the
  // body ran to its terminal 204.
  out.push(`    ${renderHonoStoreLogCall("workflowCompleted", `workflow: "${wf.name}"`)}`);
  if (announced && corrParam) {
    const announce = announceInstance(wf, "events", corrParam.name);
    // A failed start wrote no instance.
    out.push(er ? `    if (!(${entryErrorTest(er)})) ${announce.trim()}` : `  ${announce}`);
  }
  const answer = result ? serializedResult(result.type, ctx, home) : { pre: [], value: "" };
  if (dispatch) {
    // What the start answers (`startAnswer`): the create's result, else the
    // started instance's id, else nothing.
    const a = dispatch.answer;
    if (a.kind === "result") {
      if (er) out.push(`    if (${entryErrorTest(er)}) return workflowResult;`);
      out.push(...answer.pre, `    return ${answer.value};`);
    } else if (a.kind === "instance-id")
      out.push(`    return ${DOMAIN_NAMES.ts.binding(a.param.name)};`);
    else out.push(`    return undefined;`);
    // The route's body sits two deeper than a module function's.
    const fnBody = out.slice(1).map((l) => (l.startsWith("  ") ? l.slice(2) : l));
    return [out[0]!, ...fnBody, `}`];
  }
  out.push(
    ...(result ? [...answer.pre, ...answerLines(answer.value, 200)] : [answerEmptyLine(204)]),
  );
  out.push(`  },`);
  out.push(`);`);
  return out;
}
