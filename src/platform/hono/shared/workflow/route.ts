// A workflow's command route.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsLocal } from "../../../../generator/_imports/ts.js";
import { opUnionResponses } from "../../../../generator/_payload/union-wire.js";
import { camelId, DOMAIN_NAMES, SCHEMA_NAMES } from "../../../../generator/_symbols/plan.js";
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
import { STORE_WORK } from "../../../../generator/typescript/open-repository.js";
import {
  renderModuleExpr,
  renderModuleType,
} from "../../../../generator/typescript/render-module-expr.js";
import { renderTsStatements } from "../../../../generator/typescript/render-stmt.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { branchAnswer } from "../../../../ir/plan/branch-answer.js";
import { workflowStartOperation } from "../../../../ir/plan/command-bus.js";
import type { CreateOmissions } from "../../../../ir/plan/create-omissions.js";
import { crossOrgEmits } from "../../../../ir/plan/cross-org-emit.js";
import { apiCallSteps } from "../../../../ir/plan/effect-key.js";
import { bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import {
  bodyPorts,
  byIdLoadScope,
  commandCreateReturnsSelf,
  type WritePoint,
  workflowRouteErrorStatuses,
  workflowStartKey,
  workflowWritePoint,
} from "../../../../ir/plan/index.js";
import { callsOutside, outsideEffects } from "../../../../ir/plan/outside-effects.js";
import { workflowRequestParams } from "../../../../ir/plan/workflow-request.js";
import type { SendIR } from "../../../../ir/plan/workflow-sends.js";
import type { WorkflowStart } from "../../../../ir/plan/workflow-start.js";
import { WORKFLOW_STARTED } from "../../../../ir/plan/workflow-start.js";
import { createHoldsTransaction } from "../../../../ir/plan/workflow-transaction.js";
import type {
  EnrichedBoundedContextIR,
  ExprIR,
  IsolationLevel,
  SystemIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import { commandBodyOptional } from "../../../../ir/util/command-body.js";
import { requestRecordFor } from "../../../../ir/util/handler-contracts.js";
import { walkWorkflowStmtsDeep, workflowEmits } from "../../../../ir/util/walk.js";
import { reasonPhrase } from "../../../../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
  workflowRunPath,
} from "../../../../ir/util/workflow-command-route.js";
import { facadeCreate } from "../../../../ir/util/workflow-own-state.js";
import { workflowFnCamel } from "../../../../util/naming.js";
import {
  type BodyStores,
  bodyStores,
  closeTransaction,
  currentUserLine,
  onDatabaseLine,
  openTransaction,
  raiseCollected,
  WORK,
  withoutUnread,
} from "../body-frame.js";
import { commandMiddlewareLines } from "../command-entry.js";
import { requestKeyBase } from "../effect-key-builder.js";
import { omissionsOf } from "../explicit-handlers/shared.js";
import { answerEmptyLine, answerLines, answerSchema, refusalAnswers } from "../handler-answer.js";
import { wireToDomainExpr, zodForResponse } from "../routes-builder.js";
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
  asSentFrom,
  bodySends,
  collectReposForWorkflow,
  homeOf,
  mergeReadRepoRepos,
  NO_CROSS_ORG,
  type RepoHandle,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  type StartDispatch,
  storeLog,
} from "./shared.js";
import { allocateLiteral } from "./state.js";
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
      out.push(`${head} {`, renderTsStatements(fn.body.stmts, false, undefined), `}`);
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
  /** The function the body becomes: the `dispatch<Record>` a record whose one catcher is
   *  this create starts the workflow through, or the one its command route calls. */
  readonly dispatch: StartDispatch;
  /** The workflow's database, on a deployable with several. */
  readonly database?: string | undefined;
  /** Its tenancy decides the body's cross-tenant emits, its contexts the name
   *  the body's effect keys are told apart by. */
  /** The context that declares the workflow, where `ctx` pools several. */
  readonly home?: string | undefined;
  readonly sys?: SystemIR | undefined;
  /** A ui listens to this workflow's completion notice. */
  readonly announced: boolean;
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
  /** The request fields the body hands on as they came: its record says which were
   *  left out, and its locals read `null` for those. */
  readonly omissions: CreateOmissions;
  /** Parameter name → domain expression, so every reference in the body
   *  resolves to the record's field, which is in domain values already: the record
   *  itself when the create takes it whole, else one field per parameter. */
  readonly paramExprs: Map<string, string>;
  /** The repositories the body reads, those a `reading` domain service it calls
   *  needs included. */
  readonly repos: ReturnType<typeof collectReposForWorkflow>;
  readonly handleOf: RepoHandle;
  readonly stores: BodyStores;
  /** aggregate name → its repo variable, so an aggregate answer reads its row
   *  back through the repo. */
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

/** {@link createOmissions} of a start's body. */
export const startOmissions = (wf: WorkflowIR, ctx: EnrichedBoundedContextIR): CreateOmissions => {
  const rateLimit = facadeCreate(wf)?.rateLimit;
  const answer = commandCreateResult(wf)?.value;
  return omissionsOf(
    {
      params: wf.params,
      statements: wf.statements,
      ...(answer ? { returnValue: answer } : {}),
      ...(rateLimit ? { rateLimit } : {}),
    },
    ctx,
  );
};

function routeFacts(input: WorkflowRouteInput): RouteFacts {
  const { wf, ctx, dispatch, records, database, sys, durable } = input;
  const result = commandCreateResult(wf);
  const er = commandCreateEntryResult(wf);
  const paramExprs = new Map<string, string>();
  for (const p of wf.params)
    paramExprs.set(p.name, dispatch.whole === p.name ? "__record" : `__record.${p.name}`);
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
    omissions: startOmissions(wf, ctx),
    paramExprs,
    repos,
    handleOf,
    stores: bodyStores(handleOf),
    repoVarByAgg: new Map(repos.map((r) => [r.aggName, handleOf(r.repoName)])),
    crossOrg,
    counted: countedEntryLines({ ...wf, limits: limit ? [limit] : [] }, ctx, {
      paramExprs,
      door: "start",
      crossOrg,
      principal: true,
      inDispatch: !dispatch.ownRoute,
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

/** The function that starts a workflow: its entry, the body up to its write, and what it
 *  answers. */
export function emitWorkflowStart(input: WorkflowRouteInput): string[] {
  const r = routeFacts(input);
  const body = [...startEntry(r), ...routeWrites(r), ...startResult(r)];
  const user = currentUserLine(body, "    ");
  const rest = [...user, ...withoutUnread(body)];
  const works = new RegExp(`\\b${WORK}\\b`).test(rest.join("\n"));
  return [...dispatchHead(r, r.dispatch, works), ...rest.map(dedented), `}`];
}

/** The body is rendered at a route handler's depth, two deeper than a module function's. */
const dedented = (l: string): string => (l.startsWith("  ") ? l.slice(2) : l);

/** A workflow's command route: it parses the request, calls the start (`call`) and
 *  answers what it returns. */
export function emitWorkflowRoute(input: WorkflowRouteInput, call: string): string[] {
  const r = routeFacts(input);
  const { wf, ctx, dispatch, result, er } = r;
  // The shared catalog identity (field `workflow`) means a dashboard pivots on
  // one event name across every backend.  It is logged ahead of the parameters, whose
  // conversion may refuse the request.
  // A field the body tells left out from `null` keeps that.
  const { fields: absent } = r.omissions;
  const own = (name: string, type: TypeIR): string => {
    const value = wireToDomainExpr(`body.${name}`, type, ctx, true);
    return absent.has(name) ? `body.${name} === undefined ? undefined : ${value}` : value;
  };
  const whole = (type: TypeIR): string => {
    const value = wireToDomainExpr("body", type, ctx, true);
    const kept = (requestRecordFor(type, ctx)?.fields ?? []).filter((f) => absent.has(f.name));
    return kept.length === 0
      ? value
      : `{ ...${value}, ${kept.map((f) => `${f.name}: ${own(f.name, f.type)}`).join(", ")} }`;
  };
  const record =
    dispatch.whole === undefined
      ? `{ ${wf.params.map((p) => `${p.name}: ${own(p.name, p.type)}`).join(", ")} }`
      : whole(wf.params[0]!.type);
  const started = `${call}(${T.requestWork}(__c), ${wf.params.length === 0 ? "{}" : record})`;
  const run = keysEffects(r)
    ? `${T.runSent}(${requestKeyBase("__c", workflowStartKey(r.sys, ctx, wf.name, r.beside))}, () => ${started})`
    : started;
  return [
    ...routeHead(r),
    `    ${storeLog("workflowStarted", `workflow: "${wf.name}"`)}`,
    // The name this run is announced under, parked on the request context so the
    // file's single `onError` can close the narrative with `workflow_failed`
    // whichever arm answers.  An instance READ is not a run, which is why only
    // the command route sets this.  Typed by the emitted `ContextVariableMap`
    // augmentation in `obs/log.ts`.
    `    __c.set("workflow", ${JSON.stringify(wf.name)});`,
    ...(result
      ? [
          `    const __result = await ${run};`,
          ...(er ? refusalAnswers(er, ctx, "__result") : []),
          ...answerLines("__result", 200),
        ]
      : [`    await ${run};`, answerEmptyLine(204)]),
    `  },`,
    `);`,
  ];
}

/** Whether the body keys an outside effect, itself or through what it sends. */
function keysEffects(r: RouteFacts): boolean {
  const { statements } = r.wf;
  const sends = routeSends(r);
  return (
    apiCallSteps(statements).length > 0 ||
    bodyPorts(statements).some((p) => p.kind === "effect") ||
    (sends !== undefined && sendKeyLines(statements, sends, "", "").length > 0)
  );
}

/** The start function's signature, and its `work` on the workflow's own database. */
function dispatchHead(r: RouteFacts, dispatch: StartDispatch, works: boolean): string[] {
  const elsewhere = works && r.database !== undefined;
  const work = elsewhere ? "__given" : works ? WORK : "_work";
  // A record's limit counts the route's own call, not a body that sends it.
  const entry = facadeCreate(r.wf)?.rateLimit && !dispatch.ownRoute ? ", __entry = false" : "";
  return [
    `export async function ${dispatch.fn}(${work}: ${STORE_WORK}, ${r.wf.params.length === 0 ? "_record" : "__record"}: ${dispatch.recordTs}${entry}) {`,
    ...(elsewhere ? onDatabaseLine("__given", r.database, "  ") : []),
  ];
}

/** Whether a start of `wf` waits for another service while it holds no transaction. */
export const waitsOutside = (wf: WorkflowIR, ctx: EnrichedBoundedContextIR): boolean =>
  !createHoldsTransaction(wf) && callsOutside(wf, [ctx]);

/** The route's declaration, down to its parsed request body. */
function routeHead(r: RouteFacts): string[] {
  const { wf, ctx, result, split } = r;
  const out: string[] = [];
  out.push(`${T.serve}(app,`);
  out.push(`  createRoute({`);
  out.push(`    method: "post",`);
  out.push(`    path: "${workflowRunPath(wf).slice("/workflows".length)}",`);
  out.push(`    tags: ["workflows"],`);
  out.push(`    operationId: "${camelId(workflowStartOperation(wf))}",`);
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
      waitsOutside(wf, ctx),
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
 *  the locals the write and the answer use, and the effect keys. */
function startEntry(r: RouteFacts): string[] {
  const { wf, ctx, dispatch, result, er } = r;
  const out: string[] = [];
  if (!dispatch.ownRoute) out.push(`    ${storeLog("workflowStarted", `workflow: "${wf.name}"`)}`);
  const { fields, whole } = r.omissions;
  for (const p of wf.params) {
    const handedOnly = whole === undefined && fields.has(p.name) && !r.omissions.readBeside;
    if (handedOnly) continue;
    const sent = r.paramExprs.get(p.name);
    const orNull = [...fields].map(
      (f) => `${DOMAIN_NAMES.ts.field(f)}: ${sent}.${DOMAIN_NAMES.ts.field(f)} ?? null`,
    );
    const read =
      p.name === whole && r.omissions.readBeside
        ? `{ ...${sent}, ${orNull.join(", ")} }`
        : whole === undefined && fields.has(p.name)
          ? `${sent} ?? null`
          : sent;
    out.push(`    const ${DOMAIN_NAMES.ts.binding(p.name)} = ${read};`);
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
  // are keyed under the key of the send or the request that reached it
  // (`runSent`), so a retry repeats them, else under this execution
  // (`EFFECT_KEY_BASES`, `SEND_EFFECT_KEY_BASES`).
  const effectKey = `${T.sentKeyBase}() ?? ${T.randomUUID}()`;
  if (apiCallSteps(wf.statements).length > 0) out.push(`    ${T.beginEffectKeys}(${effectKey});`);
  if (bodyPorts(wf.statements).some((p) => p.kind === "effect"))
    out.push(`    ${T.beginPortKeys}(${effectKey});`);
  const sends = routeSends(r);
  if (sends) out.push(...sendKeyLines(wf.statements, sends, effectKey, "    "));
  // An `error` answer leaves the body, and the transaction open at that point,
  // by throwing the request's rollback marker.
  if (er) out.push(`    const __rollback = new Error("expected failure");`);
  return out;
}

/** How the body's sends are rendered. */
const routeSends = (r: RouteFacts): SendRendering | undefined =>
  bodySends(r.wf.statements, r.records, r.database);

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

/** The statements that only read or refuse, and the blocks, which are what
 *  they hold. */
const EFFECT_FREE: ReadonlySet<WorkflowStmtIR["kind"]> = new Set([
  "precondition",
  "requires",
  "not-found",
  "fail",
  "expr-let",
  "repo-let",
  "repo-run",
  "history-let",
  "event-stream-let",
  "instance-let",
  "projection-let",
  "if",
  "if-let",
  "variant-match",
  "for-each",
  "with-tenant",
  "with-user",
] as const);

/** True when `st`, or a statement anywhere inside it, does more than read and
 *  refuse. */
function hasEffect(st: WorkflowStmtIR): boolean {
  let effect = false;
  walkWorkflowStmtsDeep(st, (inner) => {
    if (!EFFECT_FREE.has(inner.kind)) effect = true;
  });
  return effect;
}

/** A command start of a key that has an instance changes nothing: it is
 *  refused.  The answer names the key only on the start's own route, where the
 *  caller sent it; a `send` may hold one the caller never saw. */
const refuseStarted = (wf: WorkflowIR, key: string | undefined): string =>
  `throw new ${T.DisallowedError}(\`workflow ${wf.name} already has an instance${key === undefined ? " for this key" : ` for \${${key}}`}\`, ${JSON.stringify(WORKFLOW_STARTED.code)});`;

/** The body's statements and its one write, in the plan's order.  The
 *  transaction callback closes at the commit; only the spelling of each step is
 *  Hono's. */
function routeWrites(r: RouteFacts): string[] {
  const { wf, ctx, dispatch, er, corrParam, streamParam, repos, handleOf, stores, writePoint } = r;
  const { opensAt, steps } = writePoint;
  const [inner, outer] = splitPostBody(steps, "commit");
  const [committed, answered] = splitPostBody(outer, "entry-error-answer");
  const inTx = writePoint.transaction === "held";
  const commits = steps.some((st) => st.kind === "commit");
  const recordedInTx = answerInWrite(r);
  // The body's own indent, and the write point's.
  const bodyInd = inTx ? "      " : "    ";
  const ind = commits ? "      " : "    ";
  const caughtRollback = [
    `    } catch (err) {`,
    `      if (err !== __rollback) throw err;`,
    `    }`,
  ];
  // What the body emitted goes with its writes: raised last, so a failure raises
  // nothing.
  const raises = (pad: string): string[] =>
    workflowEmits(wf.statements).length > 0 ? [raiseCollected(pad)] : [];
  const run = openWorkflowRun(wf);
  const streamKey = `${DOMAIN_NAMES.ts.binding(streamParam?.name ?? "")} as string`;
  const leaves: PostBodyLeaves = {
    // The commands a body sends save the rows they change and record their
    // history; the body has no row, audit or lineage of its own.
    exitSaves: () => [],
    auditFlush: () => [],
    stateRowSave: () => [
      corrParam
        ? `${ind}await ${run}.save(state);`
        : `${ind}await ${run}.append(${streamKey}, workflowEvents);`,
    ],
    provenanceFlush: () => [],
    // `raise` records the durable ones in the transaction it is called in.
    durableCapture: () => [],
    result: () => [...routeResult(r, ind), ...(recordedInTx?.inTx ?? []).map((l) => `${ind}${l}`)],
    commit: (st) => [
      ...raises(ind),
      closeTransaction("    ", r.level),
      ...(st.entry ? caughtRollback : []),
    ],
    // The transaction sends out what was raised in it once it has committed.
    aggregateEventsFlush: () => [],
    // The caller answers an error variant.
    entryErrorAnswer: () => [],
    emitDispatch: () => (commits || er ? [] : raises("    ")),
  };
  const head: string[] = (recordedInTx?.before ?? []).map((l) => `    ${l}`);
  // The `try` spans the body, so a `fail` before the transaction opens leaves
  // through the same catch.
  if (er) head.push(`    try {`);
  // An `error` answer is caught here, so what it leaves is a savepoint in an open one.
  const opens = openTransaction("    ", "", er ? "transaction" : "join");
  if (inTx) head.push(opens);
  head.push(...stores.open(repos, bodyInd));
  if (corrParam) {
    const fresh = allocateLiteral(wf, ctx, { keyExpr: corrParam.name });
    // The load holds the instance to the end of the transaction
    // (`createHoldsTransaction`), so of two first starts one is refused.
    head.push(
      `${bodyInd}const __started = (await ${run}.load(${corrParam.name})) !== undefined;`,
      `${bodyInd}const state: ${workflowStateType(wf)} = ${fresh};`,
    );
  } else if (streamParam) {
    head.push(
      `${bodyInd}const { state, started } = await ${run}.load(${streamKey});`,
      `${bodyInd}void state;`,
    );
  }
  const answer = branchAnswer(wf.statements, r.result?.value);
  const carried = carriedLetLines(answer, ctx, bodyInd);
  // The body's statements, those the counted entry already ran left empty.
  const renderBody = (pad: string) =>
    renderWorkflowStmtChunks(
      wf.statements,
      honoWorkflowStmtTarget(
        ctx,
        bodyGatePlan(wf.statements, ctx, "start"),
        r.paramExprs,
        byIdLoadScope(wf, ctx),
        stores,
        r.receiver,
        routeSends(r),
        r.crossOrg,
        handleOf,
        undefined,
        answer,
        homeOf(wf, ctx, r.sys),
        undefined,
        asSentFrom(r.omissions, "__record"),
      ),
      pad,
    ).map((chunk, i) => (i < r.counted.gates ? [] : chunk));
  // A `from-send` body runs its statements up to `opensAt` on its own `work`, and
  // the rest inside the transaction.
  const reads = opensAt === undefined ? [] : renderBody("    ").slice(0, opensAt);
  const rest = renderBody(opensAt === undefined ? bodyInd : ind).slice(reads.length);
  // The transaction a body opens after its reads opens again the repositories what
  // runs in it uses; the names shadow the outer ones.
  const openLate = (inside: readonly string[]): string[] => [
    opens,
    ...stores.reopen(inside, ind),
    ...inside,
  ];
  // The transaction opens between the reads and the rest, so each half is its
  // own contiguous text; the gates ahead of a count are part of neither.
  const chunks = [...reads, ...rest];
  const from = r.counted.gates;
  const mid = Math.max(from, reads.length);
  // The refusal of a start whose key has an instance: after the gates, so a
  // caller who may not start learns nothing about it, and before any effect.
  // An outside call may be bound by a `let`, so the expressions are asked too.
  const goesOutside = (st: WorkflowStmtIR): boolean =>
    outsideEffects(
      { statements: [st] },
      { contexts: [ctx], commitsApart: (send) => leavesDatabase(r, send) },
    ).length > 0;
  const effectAt = wf.statements.findIndex(
    (st, i) => i >= from && (hasEffect(st) || goesOutside(st)),
  );
  const refuseAt = Math.max(mid, effectAt < 0 ? wf.statements.length : effectAt);
  const refusal =
    corrParam || streamParam
      ? [
          `${ind}if (${corrParam ? "__started" : "started"}) ${refuseStarted(wf, !dispatch.ownRoute ? undefined : corrParam ? corrParam.name : streamKey)}`,
        ]
      : [];
  pushRouteFragment(r, chunks.slice(from, mid), wf.statements.slice(from, mid));
  pushRouteFragment(r, chunks.slice(mid, refuseAt), wf.statements.slice(mid, refuseAt));
  pushRouteFragment(r, chunks.slice(refuseAt), wf.statements.slice(refuseAt));
  const written = [...renderPostBody(inner, leaves), ...renderPostBody(committed, leaves)];
  const split = refuseAt - reads.length;
  const statements = [
    ...rest.slice(0, split).flat(),
    ...refusal,
    ...rest.slice(split).flat(),
    ...carried.tail,
  ];
  return [
    ...head,
    ...carried.head,
    ...reads.flat(),
    ...(opensAt !== undefined
      ? openLate([...statements, ...written])
      : // An `end` body writes its outbox rows in one short transaction, opened here.
        writePoint.transaction === "end" && commits
        ? [...statements, ...openLate(written)]
        : [...statements, ...written]),
    ...(er && !commits ? [...raises("    "), ...caughtRollback] : []),
    ...renderPostBody(answered, leaves),
  ];
}

/** Record where a run of body statements lands (source-map).
 *  A fragment anchors by the FINAL text, so the function's own indent is applied
 *  here.  The body of a command route's start carries them: a second function of the
 *  same body would hold the same text. */
function pushRouteFragment(
  r: RouteFacts,
  chunks: readonly string[][],
  statements: WorkflowStmtIR[],
): void {
  if (!r.opFragments || !r.dispatch.ownRoute || chunks.length === 0) return;
  const chunkTexts = chunks.map((ls) =>
    ls
      .flatMap((l) => l.split("\n"))
      .map(dedented)
      .join("\n"),
  );
  r.opFragments.push({
    fragmentText: chunkTexts.join("\n"),
    subRegions: statementSubRegions(statements, chunkTexts, `${r.ctx.name}.${r.wf.name}`),
  });
}

/** The success path after the write: the narrative line, the completion notice
 *  and what the start answers.  A refusal or a domain error leaves before it. */
function startResult(r: RouteFacts): string[] {
  const { wf, ctx, dispatch, result, er, corrParam } = r;
  const out = [`    ${storeLog("workflowCompleted", `workflow: "${wf.name}"`)}`];
  if (r.announced && corrParam) {
    const announce = announceInstance(wf, corrParam.name, "    ");
    // A failed start wrote no instance.
    out.push(er ? `    if (!(${entryErrorTest(er)})) ${announce.trim()}` : announce);
  }
  const recordedInTx = answerInWrite(r);
  const answer = recordedInTx
    ? { pre: [], value: recordedInTx.value }
    : result
      ? serializedResult(result.type, wf.name, ctx, r.home ?? ctx.name)
      : { pre: [], value: "" };
  // What the start answers (`startAnswer`): the create's result, else the
  // started instance's id, else nothing.
  const a = dispatch.answer;
  if (a.kind === "result") {
    if (er) out.push(`    if (${entryErrorTest(er)}) return workflowResult;`);
    return [...out, ...answer.pre, `    return ${answer.value};`];
  }
  if (a.kind === "none") return out;
  return [...out, `    return ${DOMAIN_NAMES.ts.binding(a.param.name)};`];
}
