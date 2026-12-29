// What every part of the workflow builder shares: repository handles, transaction options, sends, the completion notice.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import type { LogEventKey } from "../../../../generator/_obs/log-events.js";
import { renderHonoStoreLogCall } from "../../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES, TS_RUNTIME, tsRepoHandle } from "../../../../generator/_symbols/plan.js";
import { NODE_MODULES } from "../../../../generator/typescript/layout.js";
import { rowsOf, type TsRenderContext } from "../../../../generator/typescript/render-expr.js";
import { renderModuleExpr } from "../../../../generator/typescript/render-module-expr.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import type { ListenerOrderKey } from "../../../../ir/plan/delivery.js";
import { apiCallSteps } from "../../../../ir/plan/effect-key.js";
import {
  bodyPorts,
  reposNeeded,
  sendsIn,
  serviceOpReadRepos,
  serviceReadRepos,
  withReadRepoRepos,
} from "../../../../ir/plan/index.js";
import { queryMethodName } from "../../../../ir/plan/query-method.js";
import { INSTANCE_NO_TENANT, workflowInstanceRowScope } from "../../../../ir/plan/route-scope.js";
import { namesBound } from "../../../../ir/plan/workflow-names.js";
import type { StartAnswer, WorkflowStart } from "../../../../ir/plan/workflow-start.js";
import type {
  BoundedContextIR,
  ExprIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import { eventIdent } from "../../../../ir/util/view-names.js";
import { writeScopeContext } from "../../../../ir/util/write-scope-guards.js";
import { noticeType } from "../../../../util/read-model-notice.js";
import { raiseCollected, WORK } from "../body-frame.js";
import { crossesDatabase, type SendRendering, type SentRecord } from "../workflow-send-builder.js";

/** A log line through the request's store, its accessor imported by use. */
export const storeLog = (event: LogEventKey, fields: string): string =>
  renderHonoStoreLogCall(event, fields, T.requestLog);

/** The `db` handle's TS type in an emitted workflow function signature —
 *  `EntityManager` under the MikroORM adapter (`persistence: mikroorm`), the
 *  Drizzle `NodePgDatabase` otherwise.  Threaded from `buildWorkflowsFile`. */
export const wfDbType = (usingMikro: boolean): string =>
  usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;

/** True when a body holds a workflow `send`. */
function hasSend(statements: readonly WorkflowStmtIR[]): boolean {
  return sendsIn(statements).length > 0;
}

/** The send rendering of one body: `undefined`
 *  when it sends nothing. */
export function bodySends(
  statements: readonly WorkflowStmtIR[],
  records: ReadonlyMap<string, SentRecord>,
  database?: string,
  answered?: SendRendering["answered"],
): SendRendering | undefined {
  return hasSend(statements)
    ? {
        records,
        ...(database === undefined ? {} : { database }),
        ...(answered ? { answered } : {}),
      }
    : undefined;
}

/** How a start's body renders as its record's `dispatch<Record>`. */
export interface StartDispatch {
  readonly fn: string;
  /** The record's TypeScript type. */
  readonly recordTs: string;
  /** The create's parameter when it takes the record whole (`create(cmd: X)`);
   *  absent when its parameters are the record's fields. */
  readonly whole?: string;
  readonly answer: StartAnswer;
  /** The start the workflow's own command route calls: the caller sent its key, so a
   *  refusal may name it, and the route has logged the start and counts every call. */
  readonly ownRoute?: boolean;
}

/** Whether the start's body keys an outside effect, itself or through a start
 *  it sends; `database` is the one the start runs on. */
export function startKeys(
  start: WorkflowStart,
  database: string | undefined,
  records: ReadonlyMap<string, SentRecord>,
): boolean {
  const { statements } = start.body;
  return (
    apiCallSteps(statements).length > 0 ||
    bodyPorts(statements).some((p) => p.kind === "effect") ||
    sendsIn(statements).some((s) => {
      const sent = records.get(`${s.context}.${s.record}`);
      return sent?.keyed === true || crossesDatabase(sent, database);
    })
  );
}

/** The drizzle const of the transactional outbox (`schema.<const>`). */
export const OUTBOX = TS_RUNTIME.outboxTable;

/** Announce an instance's key through the dispatcher, which holds it until the
 *  write commits (`workflowNotice`, `http/realtime.ts`). */
export function announceInstance(wf: WorkflowIR, key: string, pad: string): string {
  const org = workflowInstanceRowScope(wf)
    ? `, ${WORK}.caller.tenant ?? ${JSON.stringify(INSTANCE_NO_TENANT)}`
    : "";
  const notice = `${ref(tsNamed(NODE_MODULES.realtime, "workflowNotice"))}(${JSON.stringify(noticeType(wf.name))}, String(${key})${org})`;
  return raiseCollected(pad, `[${notice}]`);
}

/** Deterministic handler-function name for an event subscription —
 *  `<workflow>On<Event>` for reactors, `<workflow>Start<Event>` for
 *  event-triggered creates. */
export function handlerName(
  workflow: string,
  trigger: "on" | "create",
  event: string,
  /** Its position among the workflow's handlers of the same trigger and event
   *  (`subscriptionOrdinal`); the first is unsuffixed. */
  ordinal = 0,
): string {
  const suffix = ordinal > 0 ? String(ordinal + 1) : "";
  return `${DOMAIN_NAMES.ts.stem(workflow)}${trigger === "on" ? "On" : "Start"}${DOMAIN_NAMES.ts.type(eventIdent(event))}${suffix}`;
}

/** Repos referenced by a handler body — same derivation as
 *  `collectReposForWorkflow` but over a statement list + its saves (reactors /
 *  event-creates carry statements + savesAtExit, not a whole WorkflowIR). */
export function collectReposFromStmts(
  statements: WorkflowStmtIR[],
  ctx: BoundedContextIR,
): { repoName: string; aggName: string }[] {
  // A reactor body calls `reading` domain services like any other, so it
  // constructs their read ports too.
  return mergeHandlerReadRepoRepos(reposNeeded([statements], []), statements, [], ctx);
}

// The Hono leaf table for the shared workflow statement spine
// (`_workflow/stmt-target.ts`). Built per render call so it captures the
// `paramExprs` / `thisName` in scope (the route handler and the saga handler
// pass different bindings); the dispatch + `for-each` recursion live in the
// spine.
/** No emit crosses tenants. */
export const NO_CROSS_ORG: ReadonlySet<WorkflowStmtIR> = new Set();

/** The variable a body holds a repository in: the repository stem, unless the
 *  body binds that name itself (`let buckets = Bucket.all(…)`), which would
 *  redeclare it. */
export type RepoHandle = (repoName: string) => string;

export function repoHandles(
  bodies: readonly (readonly WorkflowStmtIR[])[],
  params: readonly { name: string }[] = [],
): RepoHandle {
  const taken = new Set(
    [...namesBound(bodies), ...params.map((p) => p.name)].map((n) => DOMAIN_NAMES.ts.binding(n)),
  );
  return (repoName) => {
    let handle = tsRepoHandle(repoName);
    while (taken.has(handle)) handle = `${handle}Repo`;
    return handle;
  };
}

export const stemHandle: RepoHandle = tsRepoHandle;

/** A keyed listener's routing key as TypeScript: the `by <expr>` value, or
 *  the event field that name-matches the correlation field. */
export function renderOrderKey(key: ListenerOrderKey, paramExprs: Map<string, string>): string {
  return key.kind === "expr"
    ? renderExprWithParams(key.expr, paramExprs)
    : `${key.param}.${key.field}`;
}

/** What a body that reads repositories tells the expression renderer. */
type ReadScope = Pick<
  TsRenderContext,
  "readRepoArgs" | "queryMethod" | "mayWrite" | "readOnlyRows"
>;

export function renderExprWithParams(
  e: ExprIR,
  paramExprs: Map<string, string>,
  thisName = "this",
  /** Resolver for the read-repo handle args a `reading`-tier domain-service
   *  call takes (domain-services.md rev. 4); threaded onto the TS render
   *  context, with the method a criterion read runs.  Empty ⇒ the expression
   *  reads no repository. */
  readScope: ReadScope = {},
): string {
  // Workflow params are local consts now; ExprIR `ref` nodes for them
  // already carry refKind="param" and the bare name.  renderTsExpr
  // emits bare names for params, which match the local consts we
  // just declared.  So a plain renderTsExpr is correct.
  //
  // `thisName` redirects `this.<stateField>` saga reads: the HTTP route
  // path leaves it `"this"` (no workflow `this` in scope there); the
  // dispatcher handler passes the loaded state-row local so
  // `this.<field>` renders as `state.field` (persisted correlation).
  void paramExprs;
  return renderModuleExpr(e, { thisName, ...readScope });
}

/** Build the read-repo resolver for a workflow's `reading`-tier domain-service
 *  calls (domain-services.md rev. 4).  Given a `<service>.<op>` call,
 *  returns the repository handle var names (the repository stem) to prepend — the
 *  read-repos the service operation consumes (derived from its body), in order.
 *  A pure service op has no ports, so the resolver returns `[]` and the call
 *  renders byte-identically. */
export function readScopeOf(ctx: BoundedContextIR, handleOf: RepoHandle = stemHandle): ReadScope {
  const { narrowed } = writeScopeContext([], ctx);
  return {
    readRepoArgs: (service, op) =>
      serviceOpReadRepos(ctx, service, op).map((p) => handleOf(p.repo)),
    queryMethod: (retrieval) => queryMethodName(ctx, retrieval),
    mayWrite: ({ aggName, row }) => {
      const repo = narrowed.get(aggName);
      if (repo === undefined || row === undefined) return undefined;
      // `getById` is the load every write goes through; it refuses a row outside
      // the write scope as absent.
      return `(await ${handleOf(repo)}.getById(${DOMAIN_NAMES.ts.binding(row)}.id).then(() => true, (err: unknown) => { if (err instanceof ${T.AggregateNotFoundError}) return false; throw err; }))`;
    },
    readOnlyRows: rowsOf(ctx),
  };
}

/** Merge a workflow's directly-used repos with the read-repo repos its
 *  `reading`-tier domain-service calls require, de-duplicated by repository
 *  name (a repo the workflow already constructs is not added twice).  Service
 *  ports append after the workflow's own repos so a port-only project stays a
 *  pure extension. */
export function mergeReadRepoRepos(
  own: { repoName: string; aggName: string }[],
  wf: WorkflowIR,
  ctx: BoundedContextIR,
): { repoName: string; aggName: string }[] {
  return withReadRepoRepos(own, serviceReadRepos(wf.statements, [], ctx));
}

/** The statements-and-expressions form of {@link mergeReadRepoRepos}, for the
 *  explicit-handler builder. */
export function mergeHandlerReadRepoRepos(
  own: { repoName: string; aggName: string }[],
  statements: WorkflowStmtIR[],
  extraExprs: readonly ExprIR[],
  ctx: BoundedContextIR,
): { repoName: string; aggName: string }[] {
  return withReadRepoRepos(own, serviceReadRepos(statements, extraExprs, ctx));
}

export function collectReposForWorkflow(wf: {
  statements: WorkflowStmtIR[];
  savesAtExit: { name: string; aggName: string; repoName: string }[];
}): {
  repoName: string;
  aggName: string;
}[] {
  // A history is read by its own module, which opens the repository itself.
  return reposNeeded([wf.statements.filter((s) => s.kind !== "history-let")], wf.savesAtExit);
}

/** What wraps an expression that runs as one unit of work over `db`: nothing in a
 *  deployable that queues no write for after it. */
export function settlingUnit(settles: boolean): readonly [string, string] {
  return settles
    ? [`${ref(tsNamed(NODE_MODULES.settledWrites, "settling"))}(db, () => `, ")"]
    : ["", ""];
}

/** The context declaring `wf`, of the hosted ones `ctx` pools. */
export function homeOf(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  sys: Pick<SystemIR, "subdomains"> | undefined,
): BoundedContextIR {
  const declaring = (sys?.subdomains ?? [])
    .flatMap((sd) => sd.contexts)
    .find((c) => c.workflows.some((w) => w.name === wf.name));
  return declaring ?? ctx;
}
