// A workflow's command route.

import { readsLocalName, ref } from "../../../../generator/_imports/symbol.js";
import { tsLocal } from "../../../../generator/_imports/ts.js";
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
import { openRepository, repositoryRef } from "../../../../generator/typescript/open-repository.js";
import { ownHandle } from "../../../../generator/typescript/own-handle.js";
import {
  MODULE_NAMES,
  renderModuleExpr,
  renderModuleType,
} from "../../../../generator/typescript/render-module-expr.js";
import { renderTsStatements } from "../../../../generator/typescript/render-stmt.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { branchAnswer } from "../../../../ir/plan/branch-answer.js";
import { crossOrgEmits } from "../../../../ir/plan/cross-org-emit.js";
import { apiCallSteps } from "../../../../ir/plan/effect-key.js";
import { bodyCallGatesUseCurrentUser, bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import {
  byIdLoadScope,
  commandCreateReturnsSelf,
  type WritePoint,
  workflowNeedsCurrentUser,
  workflowRouteErrorStatuses,
  workflowStartKey,
  workflowWritePoint,
} from "../../../../ir/plan/index.js";
import { outsideEffects } from "../../../../ir/plan/outside-effects.js";
import {
  workflowRequestParams,
  workflowStartRecord,
} from "../../../../ir/plan/workflow-request.js";
import type { SendIR } from "../../../../ir/plan/workflow-sends.js";
import type { WorkflowStart } from "../../../../ir/plan/workflow-start.js";
import type {
  EnrichedBoundedContextIR,
  ExprIR,
  IsolationLevel,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../../ir/types/loom-ir.js";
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
import { type CountedEntry, countedEntryLines } from "./counted.js";
import {
  entryErrorTest,
  entryResultLines,
  serializedInTransaction,
  serializedResult,
  taggedEntryValue,
  workflowResultTs,
} from "./exits.js";
import {
  announceInstance,
  bodySends,
  collectReposForWorkflow,
  dispatchWorkflowEvents,
  homeOf,
  limitReadsUser,
  mergeReadRepoRepos,
  NO_CROSS_ORG,
  principalBinding,
  type RepoHandle,
  RUN_SCOPE,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  type StartDispatch,
  sendsNeedUser,
  storeLog,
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

// Emit a workflow's `function` helpers as module-scoped, workflow-namespaced
// functions.  Pure over params (the IR validators reject `this` + impurity), so
// a plain `renderTsExpr` / `renderTsStatements` with the default `this`-context
// renders the body safely.  Both the expression form and the pure block form
// (domain-services.md rev. 4) are supported — same shape the aggregate emitter uses.
export function emitWorkflowFnHelpers(wf: WorkflowIR): string[] {
  const out: string[] = [];
  for (const fn of wf.functions ?? []) {
    const params = fn.params
      .map((p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${renderModuleType(p.type)}`)
      .join(", ");
    const name = workflowFnCamel(wf.name, fn.name);
    const head = `function ${name}(${params}): ${renderModuleType(fn.returnType)}`;
    if ("expr" in fn.body) {
      out.push(`${head} { return ${renderModuleExpr(fn.body.expr)}; }`);
    } else {
      out.push(
        `${head} {`,
        renderTsStatements(fn.body.stmts, false, undefined, { thisName: "this", ...MODULE_NAMES }),
        `}`,
      );
    }
  }
  return out;
}

/** What a workflow's command route is built from. */
export interface WorkflowRouteInput {
  readonly wf: WorkflowIR;
  readonly ctx: EnrichedBoundedContextIR;
  /** The published request-component name — resolved over the WHOLE context by
   *  `buildWorkflowsFile`, because a collision is a per-document property. */
  readonly reqName: string;
  /** Source-map (workflow-body statement regions) — when passed, one
   *  `OpFragment` is pushed per contiguous run of body statements.  The file
   *  is POOLED (every workflow and reactor shares it), so it never gets a
   *  whole-file region: a fragment anchors by its exact text. */
  readonly opFragments?: OpFragment[] | undefined;
  /** `persistence: mikroorm` — `db` is the EntityManager. */
  readonly usingMikro: boolean;
  /** The level a `transactional` workflow pins (`bodyIsolation`). */
  readonly level: IsolationLevel | undefined;
  readonly records: ReadonlyMap<string, SentRecord>;
  readonly durable?: ReadonlySet<string> | undefined;
  /** Render the body as the `dispatch<Record>` function a record whose one
   *  catcher is this create starts the workflow through, not as the route. */
  readonly dispatch?: StartDispatch;
  /** The workflow's database, on a deployable with several: a dispatch takes
   *  its handle through `onDatabase` at entry. */
  readonly database?: string | undefined;
  /** Its tenancy decides the body's cross-tenant emits, its contexts the name
   *  the body's effect keys are told apart by. */
  /** The context that declares the workflow, where `ctx` pools several. */
  readonly home?: string | undefined;
  readonly sys?: SystemIR | undefined;
  /** A ui listens to this workflow's completion notice. */
  readonly announced: boolean;
  /** The principal's member naming its tenant (`runScopeLines`). */
  readonly tenantMember?: string | undefined;
  /** A named create routed beside the workflow's own start (`commandStarts`). */
  readonly beside?: string | undefined;
}

/** The input plus the facts the parts of the route share. */
interface RouteFacts extends WorkflowRouteInput {
  /** `create(…): T { … return <expr> }` — the route answers 200 with the value
   *  (the commandHandler twin); no declared result answers 204. */
  readonly result: ReturnType<typeof commandCreateResult>;
  /** An expected-failure result (`T or E`): 200 declares the success arms and
   *  each error arm's status its problem body, as on an operation route. */
  readonly er: ReturnType<typeof commandCreateEntryResult>;
  readonly split: ReturnType<typeof opUnionResponses> | null;
  /** The create param that names the instance's key: a state-bearing workflow
   *  loads or allocates the same saga row its event-triggered starter does, and
   *  its body renders against `state`.  Absent for a stateless one. */
  readonly corrParam: ReturnType<typeof commandCreateCorrelationParam>;
  /** The create param that names an event-sourced workflow's stream: the start
   *  folds what the stream holds into `state` and appends the events it folds. */
  readonly streamParam: ReturnType<typeof commandCreateKeyParam>;
  /** What the body's own fields are read from. */
  readonly receiver: "state" | "this";
  /** Parameter name → domain expression, so every reference in the body
   *  resolves to the wire-converted request field.  A record start reads its one
   *  parameter from the whole (flat) body.  A dispatch takes the record already
   *  in domain values: the record itself when the create takes it whole, else
   *  one field per parameter. */
  readonly paramExprs: Map<string, string>;
  /** The repositories the body reads, those a `reading` domain service it calls
   *  needs included. */
  readonly repos: ReturnType<typeof collectReposForWorkflow>;
  readonly handleOf: RepoHandle;
  /** aggregate name → its repo variable, so an aggregate answer reads its row
   *  back through the repo (`repo.toWire(agg)`). */
  readonly repoVarByAgg: ReadonlyMap<string, string>;
  /** The body's emits that raise their event across tenants. */
  readonly crossOrg: ReadonlySet<WorkflowStmtIR>;
  /** The gates and the count a rate-limited start runs ahead of its body. */
  readonly counted: CountedEntry;
  /** The body's one write point (`workflowWritePoint`): a `transactional`
   *  workflow holds its transaction from the first read; a body that sends a
   *  command opens it at that send; any other body writes in one short
   *  transaction at its end. */
  readonly writePoint: WritePoint;
}

/** Whether `send` goes to another database of the deployable, where it commits by itself. */
const leavesDatabase = (
  { records, database }: Pick<WorkflowRouteInput, "records" | "database">,
  send: SendIR,
): boolean => crossesDatabase(records.get(`${send.context}.${send.record}`), database);

function routeFacts(input: WorkflowRouteInput): RouteFacts {
  const { wf, ctx, dispatch, records, database, sys, durable } = input;
  const result = commandCreateResult(wf);
  const er = commandCreateEntryResult(wf);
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
  const repos = mergeReadRepoRepos(collectReposForWorkflow(wf), wf, ctx);
  const handleOf = repoHandles([wf.statements], wf.params);
  const corrParam = commandCreateCorrelationParam(wf);
  const streamParam = wf.eventSourced ? commandCreateKeyParam(wf) : undefined;
  const crossOrg = sys ? crossOrgEmits(sys, wf.statements) : NO_CROSS_ORG;
  const limit = facadeCreate(wf)?.rateLimit;
  return {
    ...input,
    result,
    er,
    split: er && result?.type.kind === "union" ? opUnionResponses(result.type.variants, ctx) : null,
    corrParam,
    streamParam,
    receiver: corrParam || streamParam ? "state" : "this",
    paramExprs,
    repos,
    handleOf,
    repoVarByAgg: new Map(repos.map((r) => [r.aggName, handleOf(r.repoName)])),
    crossOrg,
    counted: countedEntryLines({ ...wf, limits: limit ? [limit] : [] }, ctx, {
      paramExprs,
      door: "start",
      crossOrg,
      principal: true,
      inDispatch: !!dispatch,
    }),
    writePoint: workflowWritePoint(
      wf,
      ctx,
      undefined,
      durable,
      (send) => !leavesDatabase({ records, database }, send),
    ),
  };
}

/** A workflow's command route, or the `dispatch<Record>` function that starts
 *  it: the head, the entry, the body up to its write, and the answer. */
export function emitWorkflowRoute(input: WorkflowRouteInput): string[] {
  const r = routeFacts(input);
  const head = r.dispatch ? dispatchHead(r, r.dispatch) : routeHead(r);
  const rest = [...routeEntry(r), ...routeWrites(r), ...routeAnswer(r)];
  if (!r.dispatch) return [...head, ...rest, `  },`, `);`];
  // The route's body sits two deeper than a module function's.
  const [signature, ...bindings] = head;
  const fnBody = [...bindings, ...rest].map((l) => (l.startsWith("  ") ? l.slice(2) : l));
  return [signature!, ...fnBody, `}`];
}

/** The dispatch function's signature and its own database handle. */
function dispatchHead(r: RouteFacts, dispatch: StartDispatch): string[] {
  const user = dispatch.usesUser
    ? `, __currentUser?: import("${authModule("user-types")}").User`
    : "";
  // A record's limit counts the route's own call, not a body that sends it.
  const entry = facadeCreate(r.wf)?.rateLimit ? ", __entry = false" : "";
  return [
    `export async function ${dispatch.fn}(${r.database === undefined ? "db" : "__given"}: ${wfDbType(r.usingMikro)}, events: ${TT.DomainEventDispatcher}, __record: ${dispatch.recordTs}${user}${entry}) {`,
    ...(r.database === undefined ? [] : [`  const db = ${ownHandle(r.database, "__given")};`]),
  ];
}

/** The route's declaration, down to its parsed request body. */
function routeHead(r: RouteFacts): string[] {
  const { wf, ctx, result, split } = r;
  const out: string[] = [];
  out.push(`${T.serve}(app,`);
  out.push(`  createRoute({`);
  out.push(`    method: "post",`);
  out.push(`    path: "${workflowRunPath(wf).slice("/workflows".length)}",`);
  out.push(`    tags: ["workflows"],`);
  out.push(`    operationId: "${camelId(opWorkflow(wf.name, r.beside))}",`);
  out.push(
    ...commandMiddlewareLines(
      ctx,
      { kind: "workflowStart", owner: { workflow: wf.name } },
      "    ",
      r.level,
      outsideEffects(
        { statements: wf.statements, returnValue: result?.value },
        { contexts: [ctx], commitsApart: (send) => leavesDatabase(r, send) },
      ),
      facadeCreate(wf)?.rateLimit !== undefined,
    ),
  );
  out.push(`    request: {`);
  // RS-39 — a workflow started with no input has an optional body.
  out.push(
    `      body: { content: { "application/json": { schema: ${r.reqName} } }${commandBodyOptional(workflowRequestParams(wf, ctx)) ? ", required: false" : ""} },`,
  );
  out.push(`    },`);
  out.push(`    responses: {`);
  if (result && split) {
    out.push(
      `      200: { description: "OK", content: { "application/json": { schema: ${answerSchema(ref(tsLocal(split.successName)), result.type, ctx)} } } },`,
    );
    for (const s of split.errorStatuses) {
      out.push(
        `      ${s.status}: { description: ${JSON.stringify(reasonPhrase(s.status))}, content: { "application/problem+json": { schema: z.union([${T.ProblemDetails}, ${s.arms.map((a) => ref(tsLocal(a.problemName))).join(", ")}]) } } },`,
      );
    }
  } else if (result) {
    const schema = commandCreateReturnsSelf(wf)
      ? SCHEMA_NAMES.instanceResponse(wf.name)
      : zodForResponse(result.type, false);
    out.push(
      `      200: { description: "OK", content: { "application/json": { schema: ${answerSchema(schema, result.type, ctx)} } } },`,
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
  // declared 415 instead.
  out.push(`    ${T.requireJsonContentType}(__c);`);
  out.push(`    const body = __c.req.valid("json");`);
  return out;
}

/** Everything bound before the body runs: the narrative line, the parameters,
 *  the caller, the locals the write and the answer use, and the effect keys. */
function routeEntry(r: RouteFacts): string[] {
  const { wf, ctx, dispatch, result, er, records } = r;
  const out: string[] = [];
  // The shared catalog identity (field `workflow`) means a dashboard pivots on
  // one event name across every backend.  ALS-backed (`renderHonoStoreLogCall`)
  // since the handler param is `__c`, not the `c` the per-request renderer
  // hardcodes; the request-bound child logger still resolves via ALS.
  out.push(`    ${storeLog("workflowStarted", `workflow: "${wf.name}"`)}`);
  // The name this run is announced under, parked on the request context so the
  // file's single `onError` can close the narrative with `workflow_failed`
  // whichever arm answers.  An instance READ is not a run, which is why only
  // the command route sets this.  Typed by the emitted `ContextVariableMap`
  // augmentation in `obs/log.ts`.
  if (!dispatch) out.push(`    __c.set("workflow", ${JSON.stringify(wf.name)});`);
  for (const p of wf.params) {
    out.push(`    const ${DOMAIN_NAMES.ts.binding(p.name)} = ${r.paramExprs.get(p.name)};`);
  }
  // The body's own reads of `currentUser`, and those of the gates, creates and
  // commands it reaches, all resolve to this one binding; without it a
  // `requires` would throw a ReferenceError (500) instead of refusing (403).
  if (
    limitReadsUser(wf) ||
    workflowNeedsCurrentUser(wf, ctx) ||
    exprUsesCurrentUser(result?.value) ||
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
  out.push(...r.counted.lines);
  if (workflowEmits(wf.statements).length > 0) {
    out.push(`    const workflowEvents: ${TT.Events}.DomainEvent[] = [];`);
  }
  // The result is computed where the body's lets are in scope (inside the
  // transaction callback) and serialized after it completes — so a
  // transactional workflow's value is read inside the tx and sent after commit.  `!`:
  // assigned in a callback TS's flow analysis cannot see into.
  if (result) out.push(`    let workflowResult!: ${workflowResultTs(wf, result.type, er, ctx)};`);
  // The body's calls to other deployables, and its sends to another database,
  // are keyed under the request's own key, else this execution
  // (`EFFECT_KEY_BASES`, `SEND_EFFECT_KEY_BASES`).
  const effectKey = dispatch
    ? `${T.randomUUID}()`
    : requestKeyBase("__c", workflowStartKey(r.sys, ctx, wf.name, r.beside));
  if (apiCallSteps(wf.statements).length > 0) out.push(`    ${T.beginEffectKeys}(${effectKey});`);
  const sends = routeSends(r, r.writePoint.transaction !== "end");
  if (sends) out.push(...sendKeyLines(wf.statements, sends, effectKey, "    "));
  if (r.corrParam || r.streamParam)
    out.push(...runScopeLines(wf, dispatch ? "send" : "request", r.tenantMember, "    "));
  // An `error` answer leaves the body, and the transaction open at that point,
  // by throwing the request's rollback marker.
  if (er) out.push(`    const __rollback = new Error("expected failure");`);
  return out;
}

/** How the body's sends are rendered, inside its transaction or before it. */
function routeSends(r: RouteFacts, inTransaction: boolean): SendRendering | undefined {
  return bodySends(
    r.wf.statements,
    inTransaction ? { handle: "tx", events: "__deferred" } : { handle: "db", events: "events" },
    r.records,
    r.database,
  );
}

/** The assignment of the declared result, read while the body's bindings are in
 *  scope. */
function routeResult(r: RouteFacts, ind: string): string[] {
  const { wf, ctx, result, er } = r;
  const renderValue = (e: ExprIR) =>
    renderExprWithParams(e, r.paramExprs, r.receiver, readScopeOf(ctx, r.handleOf));
  if (er)
    return entryResultLines(er, renderValue, ind, (leaf, rendered, pad) => [
      `${pad}workflowResult = ${taggedEntryValue(leaf, rendered, r.repoVarByAgg)};`,
      // An error rolls the whole command back: it leaves the transaction by
      // throwing the request's rollback marker.
      ...(leaf.arm.kind === "error" ? [`${pad}throw __rollback;`] : []),
    ]);
  if (!result) return [];
  // `return this` answers the instance the body leaves.
  const value = commandCreateReturnsSelf(wf) ? "state" : renderValue(result.value);
  return [`${ind}workflowResult = ${value};`];
}

/** The answer serialized in the start's own transaction, where its reads are recorded:
 *  their entries commit or roll back with it.  Undefined where nothing is recorded, or
 *  the body writes nothing. */
function answerInWrite({ wf, ctx, result, er, home, writePoint }: RouteFacts) {
  return result && writePoint.steps.some((st) => st.kind === "commit")
    ? serializedInTransaction(result.type, wf.name, er, ctx, home ?? ctx.name)
    : undefined;
}

/** The body's statements and its one write, in the plan's order.  The
 *  transaction callback closes at the commit; only the spelling of each step is
 *  Hono's. */
function routeWrites(r: RouteFacts): string[] {
  const { wf, ctx, dispatch, er, corrParam, streamParam, repos, handleOf, usingMikro, writePoint } =
    r;
  const { opensAt, steps } = writePoint;
  const out: string[] = [];
  const [inner, outer] = splitPostBody(steps, "commit");
  const [committed, answered] = splitPostBody(outer, "entry-error-answer");
  const inTx = writePoint.transaction === "held";
  const commits = steps.some((st) => st.kind === "commit");
  const handle = commits ? "tx" : "db";
  const recordedInTx = answerInWrite(r);
  // The body's own indent, and the write point's.
  const bodyInd = inTx ? "      " : "    ";
  const ind = commits ? "      " : "    ";
  const caughtRollback = [
    `    } catch (err) {`,
    `      if (err !== __rollback) throw err;`,
    `    }`,
  ];
  // The instance row loads and saves on the SAME handle the body's repositories
  // use, so it commits or rolls back with the commands the body sends.
  const run = (on: string): string => openWorkflowRun(wf, on, RUN_SCOPE);
  const streamKey = `${DOMAIN_NAMES.ts.binding(streamParam?.name ?? "")} as string`;
  const leaves: PostBodyLeaves = {
    // The commands a body sends save the rows they change and record their
    // history; the body has no row, audit or lineage of its own.
    exitSaves: () => [],
    auditFlush: () => [],
    stateRowSave: () => [
      corrParam
        ? `${ind}await ${run(handle)}.save(state);`
        : `${ind}await ${run(handle)}.append(${streamKey}, workflowEvents);`,
    ],
    provenanceFlush: () => [],
    // A durable workflow emit is owed with the workflow's writes: its outbox
    // row commits with `tx`, and only the remaining events dispatch after.
    durableCapture: () => [
      `${ind}workflowEvents.splice(0, workflowEvents.length, ...((await events.recordDurable?.(workflowEvents, tx)) ?? workflowEvents));`,
    ],
    result: () => [...routeResult(r, ind), ...(recordedInTx?.inTx ?? []).map((l) => `${ind}${l}`)],
    commit: (st) => [
      `    }${transactionOpts(r.level, usingMikro)});`,
      ...(st.entry ? caughtRollback : []),
    ],
    // A rolled-back command announces nothing: the buffered aggregate events
    // are dropped with it (and the workflow's own emits, below).
    aggregateEventsFlush: (st) => [
      st.entry && er
        ? `    if (!(${entryErrorTest(er)})) await __deferred.flush();`
        : `    await __deferred.flush();`,
    ],
    // A dispatch hands an error variant back to its caller, which answers it.
    entryErrorAnswer: () => (er && !dispatch ? refusalAnswers(er, ctx, "workflowResult") : []),
    emitDispatch: () => [dispatchWorkflowEvents("    ", r.crossOrg.size > 0)],
  };
  // Every repository inside the transaction gets a buffering dispatcher, flushed
  // once the transaction has committed: a repository's own
  // `this.db.transaction` is only a savepoint there, so a per-save dispatch
  // would announce writes a later statement rolls back.  A throw skips the
  // flush.  Durable capture (`recordDurable`) is delegated straight through, so
  // the outbox row still commits with `tx`.
  if (recordedInTx) out.push(...recordedInTx.before.map((l) => `    ${l}`));
  if (commits) out.push(`    const __deferred = ${T.deferredDispatcher}(events);`);
  // The `try` spans the body, so a `fail` before the transaction opens leaves
  // through the same catch.
  if (er) out.push(`    try {`);
  if (inTx) out.push(`    await ${txWrapperCall(usingMikro)}`);
  const [on, raises] = inTx ? ["tx", "__deferred"] : ["db", "events"];
  for (const repo of repos)
    out.push(
      `${bodyInd}const ${handleOf(repo.repoName)} = ${openRepository(repositoryRef(repo.aggName), on, raises)};`,
    );
  if (corrParam) {
    const fresh = allocateLiteral(wf, ctx, { keyExpr: corrParam.name });
    out.push(
      `${bodyInd}const state: ${workflowStateType(wf)} = (await ${run(inTx ? "tx" : "db")}.load(${corrParam.name})) ?? ${fresh};`,
    );
  } else if (streamParam) {
    out.push(
      `${bodyInd}const { state } = await ${run(inTx ? "tx" : "db")}.load(${streamKey});`,
      `${bodyInd}void state;`,
    );
  }
  const answer = branchAnswer(wf.statements, r.result?.value);
  const carried = carriedLetLines(answer, ctx, bodyInd);
  out.push(...carried.head);
  // The body's statements, those the counted entry already ran left empty.
  const renderBody = (on: "db" | "tx", sends: SendRendering | undefined, pad: string) =>
    renderWorkflowStmtChunks(
      wf.statements,
      honoWorkflowStmtTarget(
        ctx,
        bodyGatePlan(wf.statements, ctx, "start"),
        r.paramExprs,
        byIdLoadScope(wf, ctx),
        on,
        r.receiver,
        writeScopeContext(wf.statements, ctx),
        sends,
        true,
        r.crossOrg,
        handleOf,
        undefined,
        answer,
        homeOf(wf, ctx, r.sys),
      ),
      pad,
    ).map((chunk, i) => (i < r.counted.gates ? [] : chunk));
  // A `from-send` body runs its statements up to `opensAt` on the request's
  // handle and the rest inside the transaction.
  const reads =
    opensAt === undefined ? [] : renderBody("db", routeSends(r, false), "    ").slice(0, opensAt);
  // An `end` body runs whole before its transaction opens.
  const rest = renderBody(
    writePoint.transaction === "end" ? "db" : handle,
    routeSends(r, writePoint.transaction !== "end"),
    opensAt === undefined ? bodyInd : ind,
  ).slice(reads.length);
  // The transaction a body opens after its reads binds the repositories the
  // rest of it uses over its own handle; the names shadow the request's.
  const openLate = (used: readonly string[]): string[] => [
    `    await ${txWrapperCall(usingMikro)}`,
    ...repos
      .filter((repo) => used.includes(handleOf(repo.repoName)))
      .map(
        (repo) =>
          `${ind}const ${handleOf(repo.repoName)} = ${openRepository(repositoryRef(repo.aggName), "tx", "__deferred")};`,
      ),
  ];
  // An aggregate answer reads the saved row back, over the same transaction.
  const answerRepos = (er?.arms ?? []).flatMap((a) =>
    a.kind === "aggregate" ? [r.repoVarByAgg.get(a.name) ?? handleOf(plural(a.name))] : [],
  );
  out.push(...reads.flat());
  if (opensAt !== undefined) {
    const text = rest.flat();
    const used = repos
      .map((repo) => handleOf(repo.repoName))
      .filter((stem) => readsLocalName(text.join("\n"), stem));
    out.push(...openLate([...used, ...answerRepos]));
  }
  out.push(...rest.flat(), ...carried.tail);
  // The transaction opens between the reads and the rest, so each half is its
  // own contiguous text; the gates ahead of a count are part of neither.
  const chunks = [...reads, ...rest];
  const from = r.counted.gates;
  const mid = Math.max(from, reads.length);
  pushRouteFragment(r, chunks.slice(from, mid), wf.statements.slice(from, mid));
  pushRouteFragment(r, chunks.slice(mid), wf.statements.slice(mid));
  // An `end` body writes its outbox rows in one short transaction, opened here.
  if (writePoint.transaction === "end" && commits) out.push(...openLate(answerRepos));
  out.push(...renderPostBody(inner, leaves), ...renderPostBody(committed, leaves));
  if (er && !commits) out.push(...caughtRollback);
  out.push(...renderPostBody(answered, leaves));
  return out;
}

/** Record where a run of body statements lands (source-map).
 *  `buildWorkflowsFile` indents the whole route by two before it lands in the
 *  file, and a fragment anchors by the FINAL text, so the same indent is
 *  applied here.  A dispatch function carries no fragment. */
function pushRouteFragment(
  r: RouteFacts,
  chunks: readonly string[][],
  statements: WorkflowStmtIR[],
): void {
  if (!r.opFragments || r.dispatch || chunks.length === 0) return;
  const chunkTexts = chunks.map((ls) => ls.map((l) => `  ${l}`).join("\n"));
  r.opFragments.push({
    fragmentText: chunkTexts.join("\n"),
    subRegions: statementSubRegions(statements, chunkTexts, `${r.ctx.name}.${r.wf.name}`),
  });
}

/** The success path after the write: the narrative line, the completion notice
 *  and the answer.  A refusal or a domain error leaves before it. */
function routeAnswer(r: RouteFacts): string[] {
  const { wf, ctx, dispatch, result, er, corrParam } = r;
  const out = [`    ${storeLog("workflowCompleted", `workflow: "${wf.name}"`)}`];
  if (r.announced && corrParam) {
    const announce = announceInstance(wf, "events", corrParam.name);
    // A failed start wrote no instance.
    out.push(er ? `    if (!(${entryErrorTest(er)})) ${announce.trim()}` : `  ${announce}`);
  }
  const recordedInTx = answerInWrite(r);
  const answer = recordedInTx
    ? { pre: [], value: recordedInTx.value }
    : result
      ? serializedResult(result.type, wf.name, ctx, r.home ?? ctx.name)
      : { pre: [], value: "" };
  if (dispatch) {
    // What the start answers (`startAnswer`): the create's result, else the
    // started instance's id, else nothing.
    const a = dispatch.answer;
    if (a.kind === "result") {
      if (er) out.push(`    if (${entryErrorTest(er)}) return workflowResult;`);
      return [...out, ...answer.pre, `    return ${answer.value};`];
    }
    const value = a.kind === "instance-id" ? DOMAIN_NAMES.ts.binding(a.param.name) : "undefined";
    return [...out, `    return ${value};`];
  }
  if (!result) return [...out, answerEmptyLine(204)];
  return [...out, ...answer.pre, ...answerLines(answer.value, 200)];
}
