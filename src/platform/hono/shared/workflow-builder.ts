import { ref } from "../../../generator/_imports/symbol.js";
import {
  declareLocals,
  type TsDeclaration,
  tsDeclSlot,
  tsImportSlot,
  tsNamed,
} from "../../../generator/_imports/ts.js";
import { renderHonoLogCall } from "../../../generator/_obs/render-hono.js";
import { requestComponentNamer } from "../../../generator/_openapi/request-component-names.js";
import { PG_FOREIGN_KEY_VIOLATION } from "../../../generator/_persistence/pg-sqlstate.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { databaseArmLines } from "../../../generator/typescript/database-arms.js";
import type { OpFragment } from "../../../generator/typescript/emit/aggregate.js";
import { indexRowTooLargeArm } from "../../../generator/typescript/index-row-arm.js";
import {
  authModule,
  barrel,
  NODE_FILES,
  NODE_MODULES,
  obsModule,
  workflowModule,
} from "../../../generator/typescript/layout.js";
import { savePreconditionArmLines } from "../../../generator/typescript/save-precondition-arm.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { domainFloorAnswer } from "../../../generator/typescript/value-object-problem.js";
import { DELIVERY_ENVELOPE, type DeliveryRow } from "../../../ir/plan/delivery.js";
import { servesDerivedRoute } from "../../../ir/plan/derived-surface.js";
import { orglessEventNames } from "../../../ir/plan/event-org.js";
import {
  bodyIsolation,
  contextReceivesDurable,
  continuations,
  isContinuation,
  reactionBoundary,
  starterSharesEvent,
  subscriptionHandler,
  subscriptionOrdinal,
  workflowConsumerKey,
} from "../../../ir/plan/index.js";
import { UPSTREAM_FAILED } from "../../../ir/plan/ports.js";
import { RATE_LIMITED_STATUS } from "../../../ir/plan/rate-limit.js";
import { workflowInstanceRouteStatuses } from "../../../ir/plan/read-route-status.js";
import { startsCanRefuseReference } from "../../../ir/plan/ref-scope.js";
import {
  referencedDeleteAnswer,
  workflowsReachDelete,
} from "../../../ir/plan/referenced-delete.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { contextsCallUpstream } from "../../../ir/plan/upstream-answer.js";
import { workflowRequestParams, workflowStartRecord } from "../../../ir/plan/workflow-request.js";
import { startAnswer, type WorkflowStart } from "../../../ir/plan/workflow-start.js";
import type {
  EnrichedBoundedContextIR,
  EventSubscriptionIR,
  IsolationLevel,
  SystemIR,
  TypeIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import {
  aggregatesHaveUniqueKeys,
  aggregatesNeedConcurrency,
} from "../../../ir/util/aggregate-flags.js";
import { durableEventTypes } from "../../../ir/util/channels.js";
import { pagedListReads } from "../../../ir/util/paged-run.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { wireCode, wireFixedDetail, wireStatus, wireTitle } from "../../../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
  commandStarts,
  emitsCommandRoute,
  workflowRunPath,
} from "../../../ir/util/workflow-command-route.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { dropUnusedModuleDecls } from "../../../util/ts-scan.js";
import { commandNameIn } from "./command-entry.js";
import { writesCanTripDanglingReference } from "./dangling-reference.js";
import { nodeHasDomainFloorAnswer } from "./domain-floor.js";
import { rateLimitArmLines } from "./error-ladder.js";
import { failureSchemas } from "./explicit-handlers/responses.js";
import { instanceAnswer, servedInstanceReads } from "./instance-answer.js";
import { recordSchema } from "./record-body.js";
import { referencedDeleteArmLines } from "./referenced-delete.js";
import { emitWireSchema, zodFor } from "./routes-builder.js";
import { enumSchemaDecls, valueObjectSchemaDecls } from "./wire-schema-decls.js";
import {
  emitInstanceReaders,
  emitInstanceResponseSchemas,
  emitInstanceRoutes,
} from "./workflow/instances.js";
import { emitOutboxMachinery } from "./workflow/outbox.js";
import {
  emitEventSourcedHandlerFn,
  emitHandlerFn,
  type StartedInstance,
} from "./workflow/reactors.js";
import {
  payloadSchemaName,
  requestPayloads,
  requestUnions,
  zodForWorkflowParam,
} from "./workflow/request.js";
import {
  emitWorkflowFnHelpers,
  emitWorkflowRoute,
  emitWorkflowStart,
  startTakesRecord,
  type WorkflowRouteInput,
} from "./workflow/route.js";
import { handlerName, settlingUnit, storeLog, wfDbType } from "./workflow/shared.js";
import { reactionWhy } from "./workflow/state.js";
import {
  type SentRecord,
  sendOnDatabaseDecl,
  structuralResultTs,
} from "./workflow-send-builder.js";

export { type CountedEntry, countedEntryLines, countLines, takeLine } from "./workflow/counted.js";
export { entryResultLines, savedRow, taggedRecord } from "./workflow/exits.js";
export {
  emitInstanceResponseSchemas,
  instanceReaderName,
  instancesReaderName,
} from "./workflow/instances.js";
export { zodForWorkflowParam } from "./workflow/request.js";
export {
  bodySends,
  collectReposForWorkflow,
  mergeHandlerReadRepoRepos,
  NO_CROSS_ORG,
  type RepoHandle,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  startKeys,
} from "./workflow/shared.js";
export { carriedLetLines, honoWorkflowStmtTarget } from "./workflow/statements.js";

export type { SentRecord } from "./workflow-send-builder.js";

// ---------------------------------------------------------------------------
// Hono workflow emission.
//
// Per context with at least one workflow, emits `http/workflows.ts`:
//   - one `serve(app, createRoute({...}), async (c) => { ... })`
//     per workflow, mounted at POST `/<snake_workflow>` (the /workflows
//     prefix is added by `http/index.ts:createApp` via `app.route`).
//   - the handler:
//       * validates body via the per-workflow Zod request schema
//       * runs preconditions → DomainError
//       * loads / creates aggregates, invokes ops in declaration order
//       * collects workflow events into a local list
//       * raises them on the `work` it runs on, inside its transaction when it
//         has one: they go out once that has committed, and never after a rollback
//
// Repositories are opened inline on that `work` (`body-frame.ts`).
// ---------------------------------------------------------------------------

/** The functions of one workflow's bodies, its `<context>/<workflow>.workflow.ts`: its
 *  `function` helpers, the start a record reaches, and each reactor. */
export interface WorkflowBodies {
  readonly context: string;
  readonly workflow: string;
  readonly lines: string[];
  /** Source-map: the statement regions of the functions above. */
  readonly fragments: OpFragment[] | undefined;
}

export interface WorkflowFiles {
  /** `host/workflows.ts`: the routes, the dispatcher and the outbox relay. */
  readonly host: string;
  readonly bodies: readonly WorkflowBodies[];
}

/** The TypeScript type of the record a start takes, each payload record and union spelled
 *  as its fields: node declares no type for them. */
const startRecordTs = (fields: readonly StartField[], ctx: EnrichedBoundedContextIR): string =>
  `{ ${fields
    .map((f) => {
      const type: TypeIR =
        f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type;
      return `${f.name}: ${structuralResultTs(type, ctx)}`;
    })
    .join("; ")} }`;
interface StartField {
  readonly name: string;
  readonly type: TypeIR;
  readonly optional?: boolean;
}

const addBody = (to: WorkflowBodies, lines: readonly string[]): void => {
  to.lines.push(...(to.lines.length > 0 ? [""] : []), ...lines);
};

/** The module of `bodies`. */
export const workflowBodiesFile = (bodies: WorkflowBodies): string =>
  `${[
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot(barrel("ids")),
    tsImportSlot(barrel("events")),
    tsImportSlot(barrel("value-objects")),
    tsImportSlot(barrel("services")),
    "",
    ...bodies.lines,
    tsDeclSlot([sendOnDatabaseDecl()], [""]),
  ].join("\n")}\n`;

export function buildWorkflowsFile(
  ctx: EnrichedBoundedContextIR,
  /** Where the deployable keeps its system tables. */
  tables: SystemTables,
  /** Collect each body's statement regions for the source-map. */
  mapped = false,
  /** The context that declares a workflow, where `ctx` pools several: its
   *  answers are serialized by that context's module. */
  resolveContext?: (name: string) => string | undefined,
  /** `persistence: mikroorm` — emit the workflow correlation-state store
   *  (load/save/list) against the MikroORM EntityManager + Row entities instead
   *  of Drizzle.  Default false keeps the Drizzle output byte-identical. */
  usingMikro = false,
  /** The deployable carries auth: durable events record their EVENT ORIGIN
   *  (ruling D1) on the outbox row, and the relay delivers each one inside
   *  the system principal of that origin (`auth/middleware.ts`
   *  `runAsEventOrigin`).  Auth-less output is unchanged. */
  carriesOrigin = false,
  /** The isolation level a `transactional` workflow opens its transaction
   *  with: its own `transactional: <level>`, else its OWNING context's state
   *  dataSource `isolationLevel` (`bodyIsolation`).  The caller
   *  resolves it because a merged multi-context deployable's `ctx` is not the
   *  workflow's owning context.  Absent → the workflow's own level only. */
  resolveIsolation: (wf: WorkflowIR) => IsolationLevel | undefined = (wf) =>
    bodyIsolation({ kind: "workflow", wf }).level,
  /** The deployable's consumers run the redelivery dedupe
   *  (`channelPlan(...).receivesDurable`): it hosts a durable channel or
   *  consumes a durable foreign one.  Absent → this context hosts one. */
  receivesDurable: boolean = contextReceivesDurable(ctx),
  /** The system: the consumer inbox keys name each handler's declaring
   *  context (`workflowConsumerKey`). */
  sys?: SystemIR,
  /** The records a workflow `send` can dispatch (`<context>.<record>`), each
   *  with its dispatch entry. */
  sentRecords: ReadonlyMap<string, SentRecord> = new Map(),
  /** The delivery rows each durable event writes (`deliveryRows`), by event. */
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  /** The deployable's durable events (`channelPlan(...).hostedDurable`): the
   *  channel-carried ones plus the events an in-process listener consumes.
   *  Absent → the context's own durable channels. */
  durable: ReadonlySet<string> = durableEventTypes(ctx),
  /** The workflow starts a send or a route reaches (`workflowStartFor`),
   *  each rendered as its record's `dispatch<Record>`. */
  starts: readonly WorkflowStart[] = [],
  /** The database a workflow's code runs on, on a deployable keeping state in
   *  several (`ownHandle`); absent with one. */
  databaseOf: (wf: WorkflowIR) => string | undefined = () => undefined,
  /** Workflows whose completion notice a ui listens to (\`workflowNotices\`):
   *  each handler that saves an instance announces its key. */
  noticed: ReadonlySet<string> = new Set(),
  /** A delivery may leave a write that survives its rollback
   *  (`platform/settled-writes.ts`): each one runs as a unit of work. */
  settles = false,
  /** The events the broker consumer queues as listener rows
   *  (`channelPlan(...).queuedFromBroker`). */
  queued: ReadonlySet<string> = new Set(),
): WorkflowFiles {
  if (ctx.workflows.length === 0)
    return {
      host: buildProducerOutboxFile(
        ctx,
        tables,
        usingMikro,
        carriesOrigin,
        delivery,
        durable,
        queued,
      ),
      bodies: [],
    };
  const body: string[] = [];
  const contextOf = (workflow: string): string => resolveContext?.(workflow) ?? ctx.name;
  const bodies = new Map<string, WorkflowBodies>(
    ctx.workflows.map((wf) => [
      wf.name,
      {
        context: contextOf(wf.name),
        workflow: wf.name,
        lines: emitWorkflowFnHelpers(wf),
        fragments: mapped ? [] : undefined,
      },
    ]),
  );

  // The request schema of every declared record a workflow parameter names.  A
  // record lowers to an `entity` type, whose request-side zod is `z.unknown()`;
  // the component is named `<Payload>Response`, the spelling every backend
  // publishes this shape under.  Each schema below is written iff a schema of
  // the file names it.
  const schemas: TsDeclaration[] = [
    ...requestPayloads(ctx).map((pl) => ({
      name: payloadSchemaName(pl.name),
      lines: emitWireSchema(
        `const ${payloadSchemaName(pl.name)}`,
        payloadSchemaName(pl.name),
        pl.fields.map((f) => ({ name: f.name, base: zodFor(f.type), optional: f.optional })),
        [],
        new Set(pl.fields.map((f) => f.name)),
      ),
    })),
    ...requestUnions(ctx).map((u) => recordSchema(u, ctx)),
  ];

  // Per-workflow request schema — only for workflows with an HTTP command
  // surface.  An event-triggered-only workflow is invoked by the dispatcher,
  // not POSTed, and its facade param is an event type (no wire/zod form), so
  // it gets neither a request schema nor a route.
  // Resolved ONCE per file: the request-component namespace is a per-document
  // property, so the collision set has to be decided over the whole context
  // rather than per call site.
  const reqNameFor = requestComponentNamer(ctx);
  const starting = ctx.workflows.flatMap(commandStarts);
  for (const { wf, beside } of starting) {
    // Collision-aware: an aggregate operation mints `<Op><Agg>Request` by the
    // other half of this contract, and `scheduleWorkOrder` spells the same
    // string as `schedule` on `WorkOrder`.  The shared minter owner-qualifies
    // both halves when — and only when — they genuinely collide (F-026).
    const reqName = reqNameFor({ kind: "workflow", workflow: wf.name, create: beside });
    body.push(`const ${reqName} = z.object({`);
    for (const p of workflowRequestParams(wf, ctx)) {
      body.push(`  ${p.name}: ${zodForWorkflowParam(p.type, ctx)},`);
    }
    body.push(`}).openapi("${reqName}");`);
  }
  // Per-workflow instance response DTOs (workflow-instance-visibility.md):
  // the persisted correlation-state row's wire shape + its list carrier.
  // Emitted for every correlation-bearing workflow (`instanceWireShape` set
  // by enrichment) — independent of whether the workflow has a command route.
  for (const wf of ctx.workflows) {
    if (!wf.instanceWireShape) continue;
    body.push(...emitInstanceResponseSchemas(wf));
  }
  // The OpenAPI split of each expected-failure create result (`T or E`): the
  // 200 body is the success arms, and each error arm publishes its problem
  // body — the components an operation route's union declares.
  const results = new Map<string, TsDeclaration>();
  for (const { wf } of starting) {
    const r = commandCreateResult(wf);
    if (r?.type.kind !== "union" || !commandCreateEntryResult(wf)) continue;
    for (const d of failureSchemas(r.type.variants, ctx)) results.set(d.name, d);
  }
  body.push(tsDeclSlot([...results.values()]));
  // RFC 7807 ProblemDetails (with §3.2 `errors[]` extension for validation
  // failures) lives in `http/problem-details.ts` — imported at the top of
  // this file.  Same Zod schema instance referenced in every router so
  // OpenAPI dedupes the component definition.
  body.push("");

  // The instance readers — module scope, so the instance routes below and a
  // query handler's `W.instances()` / `W.instance(k)` read through one body.
  const pagedInstances = pagedListReads(ctx).workflows;
  for (const wf of ctx.workflows) {
    if (!wf.instanceWireShape) continue;
    body.push(...emitInstanceReaders(wf, pagedInstances.has(wf.name)), "");
  }

  // A derived workflow route is mounted only where the deployable serves it
  // (`servesDerivedRoute`): an api covers the context and no explicit route
  // owns the slot.
  const commandRouted = (wf: WorkflowIR): boolean =>
    emitsCommandRoute(wf) &&
    servesDerivedRoute(ctx, "post", `${API_BASE_PATH}${workflowRunPath(wf)}`);
  const instanceRoutes = (wf: WorkflowIR) => servedInstanceReads(wf, ctx);
  // Each start a send or a route reaches: the create's body as its record's
  // `dispatch<Record>`, run on the caller's handle.
  for (const start of starts) {
    const sent = sentRecords.get(`${start.context}.${start.record}`);
    if (!sent) {
      throw new Error(`workflow start ${start.context}.${start.record} has no dispatch entry`);
    }
    addBody(
      bodies.get(start.workflow.name)!,
      emitWorkflowStart({
        wf: start.body,
        ctx,
        reqName: "",
        usingMikro,
        level: resolveIsolation(start.body),
        records: sentRecords,
        home: contextOf(start.body.name),
        durable,
        dispatch: {
          fn: sent.fn,
          recordTs: startRecordTs(sent.fields, ctx),
          ...(startTakesRecord(start) ? { whole: start.create.params[0]!.name } : {}),
          answer: startAnswer(start),
        },
        database: databaseOf(start.body),
        sys,
        announced: noticed.has(start.body.name),
      }),
    );
  }
  body.push(`export function workflowsRoutes(): ${T.OpenAPIHono} {`);
  // `newApp()` from `./problem-details` pre-wires the validation hook
  // that maps Zod parse failures to 422 ProblemDetails with `errors[]`.
  body.push(`  const app = ${T.newApp}();`);
  body.push("");

  for (const { wf, beside } of starting) {
    if (!commandRouted(wf)) continue;
    const own = bodies.get(wf.name)!;
    const fn = `start${DOMAIN_NAMES.ts.type(wf.name)}${beside === undefined ? "" : DOMAIN_NAMES.ts.type(beside)}`;
    const result = commandCreateResult(wf);
    const input: WorkflowRouteInput = {
      wf,
      ctx,
      dispatch: {
        fn,
        recordTs: startRecordTs(workflowStartRecord(wf, ctx)?.record.fields ?? wf.params, ctx),
        ...(workflowStartRecord(wf, ctx) ? { whole: wf.params[0]!.name } : {}),
        answer: result ? { kind: "result", type: result.type } : { kind: "none" },
        ownRoute: true,
      },
      reqName: reqNameFor({ kind: "workflow", workflow: wf.name, create: beside }),
      opFragments: own.fragments,
      usingMikro,
      level: resolveIsolation(wf),
      records: sentRecords,
      home: contextOf(wf.name),
      durable,
      database: databaseOf(wf),
      sys,
      announced: noticed.has(wf.name),
      beside,
    };
    addBody(own, emitWorkflowStart(input));
    const start = ref(tsNamed(workflowModule(own.context, wf.name), fn));
    body.push(...emitWorkflowRoute(input, start).map((l) => `  ${l}`));
    body.push("");
  }

  // Read-only instance routes (workflow-instance-visibility.md): GET the
  // running instances + GET one by correlation id, over the saga-state table.
  // Driven off `instanceWireShape` independently of the command route — an
  // event-triggered-only saga still has instances to observe.
  for (const wf of ctx.workflows) {
    const routes = instanceRoutes(wf);
    if (!routes.list && !routes.byId) continue;
    body.push(
      ...emitInstanceRoutes(wf, workflowInstanceRouteStatuses(wf, ctx), routes, (row) =>
        instanceAnswer(row, wf, ctx, contextOf(wf.name)),
      ).map((l) => `  ${l}`),
    );
    body.push("");
  }

  body.push(`  app.onError((err, c) => {`, ...databaseArmLines());
  body.push(`    const traceId = c.get("requestId") ?? "";`);
  // The TERMINAL half of the workflow narrative.  A command route logs
  // `workflow_started` at entry, and every success path logs
  // `workflow_completed` — but a run that threw logged NEITHER a terminal
  // event nor anything else structured: the failure fell through to a bare
  // `console.error(err)` on raw stderr, outside the pino/OTel pipeline every
  // other line in this file rides.  So a failed workflow was invisible in the
  // log stream except as an unexplained `workflow_started` with no partner,
  // and a started/completed dashboard leaked one row per failure forever.
  //
  // The workflow name comes off the context (`c.set("workflow", …)` at the
  // command route's entry — see `emitWorkflowRoute`) rather than being closed
  // over here, because ONE `onError` serves every command + instance-read
  // route in the file.  Absent on the instance reads, which are not workflow
  // runs and correctly emit nothing.
  body.push(`    const failedWorkflow = c.get("workflow");`);
  body.push(
    `    if (failedWorkflow !== undefined) {`,
    `      ${renderHonoLogCall("workflowFailed", "workflow: failedWorkflow, error: err instanceof Error ? err.message : String(err)")}`,
    `    }`,
  );
  // M-T5.20 — the workflow router's denial ladder resolves through the api's
  // `httpStatus` map, exactly like the aggregate router's. Defaults 422 / 403
  // (with the reason-phrase titles the literals used) ⇒ byte-identical.
  const wfDomainStatus = wireStatus("domain-floor", ctx.structuralErrorStatuses);
  const wfForbiddenStatus = wireStatus("forbidden", ctx.structuralErrorStatuses);
  // ── the CONFLICT rungs (M-T6.28) ──────────────────────────────────────
  // A workflow step loads an aggregate, invokes an operation and `save`s it, so
  // this router raises exactly the conflicts the aggregate router does — and
  // could not express any of them: the `problem` signature was typed
  // `400 | 403 | 404 | 422 | 500`, and the file imported neither
  // `ConcurrencyError` nor `DisallowedError`.  A saga step that lost an
  // optimistic-lock race, or tripped a `unique (…)` index, therefore answered
  // `500 / "internal"` on `POST /api/workflows/<wf>` while the same conflict on
  // `/api/<agg>/…` answered 409.
  //
  // Presence-gated exactly as the aggregate router gates them, so a project with
  // neither a versioned/event-sourced aggregate nor a `unique` key emits a
  // byte-identical file.
  const wfNeedsConcurrency = aggregatesNeedConcurrency(ctx.aggregates);
  const wfHasUniqueKeys = aggregatesHaveUniqueKeys(ctx.aggregates);
  const wfDisallowedStatus = wireStatus("state-gate", ctx.structuralErrorStatuses);
  const wfUniquenessStatus = wireStatus("unique-conflict", ctx.structuralErrorStatuses);
  const wfConcurrencyStatus = wireStatus("version-conflict", ctx.structuralErrorStatuses);
  // A workflow step's `Repo.getById(...)` miss and an instance-by-id miss are
  // both the domain `NotFound` rung, so both follow the api's override.
  const wfNotFoundStatus = wireStatus("not-found", ctx.structuralErrorStatuses);
  const wfStatuses = new Set<number>([
    wireStatus("malformed-body"),
    wfForbiddenStatus,
    wfNotFoundStatus,
    wireStatus("field-invalid"),
    wfDomainStatus,
    wireStatus("internal"),
    wfDisallowedStatus,
  ]);
  if (wfHasUniqueKeys) wfStatuses.add(wfUniquenessStatus);
  if (wfNeedsConcurrency) wfStatuses.add(wfConcurrencyStatus);
  // A command create that sends to a deleting handler answers its
  // still-referenced refusal, as the handler's own route does.
  const wfReferenced = workflowsReachDelete([ctx]) ? referencedDeleteAnswer(ctx) : undefined;
  if (wfReferenced) wfStatuses.add(wfReferenced.status);
  // A port call or a mail that failed.
  const wfCallsUpstream = contextsCallUpstream([ctx]);
  if (wfCallsUpstream) wfStatuses.add(UPSTREAM_FAILED.status);
  const wfRateLimited = ctx.workflows.some((w) => w.creates.some((c) => c.rateLimit));
  if (wfRateLimited) wfStatuses.add(RATE_LIMITED_STATUS);
  const wfProblemUnion = [...wfStatuses].sort((a, b) => a - b).join(" | ");
  // RFC 7807 responder — application/problem+json + x-request-id header.
  body.push(
    `    const problem = (status: ${wfProblemUnion}, title: string, detail: string, code: string, params?: Parameters<typeof ${T.problemParams}>[2]) => ${T.answerProblem}(c, status, { title, detail, code, ...${T.problemParams}(code, c.req.path, params) }, { "x-request-id": traceId });`,
  );
  body.push(
    // Ruling D4 (#20): the gate's source text goes to the `forbidden` log line;
    // the body carries `err.detail` (the constant `Forbidden`, never the gate source).
    `    if (err instanceof ${T.ForbiddenError}) { ${renderHonoLogCall("forbidden", `message: err.message, status: ${wfForbiddenStatus}`)} return problem(${wfForbiddenStatus}, ${JSON.stringify(wireTitle("forbidden", ctx.structuralErrorStatuses))}, err.detail, ${JSON.stringify(wireCode("forbidden"))}); }`,
  );
  body.push(
    // The state-gate rung, ordered before `DomainError` as in the aggregate
    // router.  Reachability: the `when` gate is emitted at the DOMAIN-METHOD
    // entry (`_expr`-rendered in `typescript/emit/aggregate.ts`) as well as at
    // the route, so an operation invoked from a workflow step DOES evaluate it
    // and this arm answers that refusal — plus any `DisallowedError` raised
    // from user-authored code.  (Before M-T6.38 the gate was route-only and a
    // workflow-step write landed unrefused; this arm was then unreachable from
    // generated code.)
    `    if (err instanceof ${T.DisallowedError}) return problem(${wfDisallowedStatus}, ${JSON.stringify(wireTitle("state-gate"))}, err.message, err.problemCode);`,
  );
  body.push(
    `    if (err instanceof ${T.DomainError}) return ${domainFloorAnswer(nodeHasDomainFloorAnswer(ctx), wfDomainStatus, wireTitle("domain-floor", ctx.structuralErrorStatuses), `problem(${wfDomainStatus}, ${JSON.stringify(wireTitle("domain-floor", ctx.structuralErrorStatuses))}, err.message, err.problemCode)`)};`,
  );
  body.push(
    `    if (err instanceof ${T.AggregateNotFoundError}) return problem(${wfNotFoundStatus}, ${JSON.stringify(wireTitle("not-found", ctx.structuralErrorStatuses))}, err.message, ${JSON.stringify(wireCode("not-found"))});`,
  );
  // PG foreign_key_violation — a write named a reference that does not resolve
  // (a missing row, or one outside the row's tenant: ref-admission).  Answered
  // as the aggregate router answers it: the domain floor, dangling-reference.
  if (writesCanTripDanglingReference(ctx.aggregates) || startsCanRefuseReference([ctx])) {
    body.push(
      `    if (${T.sqlState}(err) === ${JSON.stringify(PG_FOREIGN_KEY_VIOLATION)}) return problem(${wfDomainStatus}, ${JSON.stringify(wireTitle("domain-floor", ctx.structuralErrorStatuses))}, ${JSON.stringify(wireFixedDetail("dangling-reference"))}, ${JSON.stringify(wireCode("dangling-reference"))});`,
    );
  }
  if (wfHasUniqueKeys) {
    body.push(
      // PG unique_violation — SQLSTATE read off `err` AND `err.cause` (drizzle
      // v5 wraps the driver error), same as the aggregate router.
      `    if (${T.sqlState}(err) === "23505") return problem(${wfUniquenessStatus}, ${JSON.stringify(wireTitle("unique-conflict"))}, ${JSON.stringify(wireFixedDetail("unique-conflict"))}, ${JSON.stringify(wireCode("unique-conflict"))});`,
    );
  }
  if (wfReferenced) body.push(...referencedDeleteArmLines(wfReferenced));
  if (wfRateLimited) body.push(...rateLimitArmLines(""));
  if (wfNeedsConcurrency) {
    body.push(
      `    if (err instanceof ${T.ConcurrencyError}) return problem(${wfConcurrencyStatus}, ${JSON.stringify(wireTitle("version-conflict"))}, err.message, ${JSON.stringify(wireCode("version-conflict"))});`,
    );
  }
  body.push(...savePreconditionArmLines([ctx]));
  if (wfCallsUpstream) {
    body.push(
      `    if (err instanceof ${T.UpstreamFailed}) return problem(${UPSTREAM_FAILED.status}, ${JSON.stringify(UPSTREAM_FAILED.title)}, ${JSON.stringify(UPSTREAM_FAILED.detail)}, ${JSON.stringify(UPSTREAM_FAILED.code)});`,
    );
  }
  body.push(
    // RS-28 — sanitized; the inner exception reaches the log, not the wire.
    // The aggregate router logs this arm through the catalog
    // (`extern_handler_threw`); this one used to `console.error` the whole
    // exception object to raw stderr instead — same fault class, two different
    // log surfaces on the same backend.
    `    if (err instanceof ${T.ExternHandlerError}) { ${renderHonoLogCall("externHandlerThrew", "aggregate: err.aggName, op: err.opName, error: err.message")} return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId }); }`,
  );
  body.push(
    ...indexRowTooLargeArm(""),
    // FRAMEWORK fault, not a domain one — hono raises `HTTPException` for the
    // faults it detects itself (a malformed JSON body is the common one, at
    // 400).  Without this arm it falls past every domain check into the
    // generic 500 below, reporting a CLIENT fault as a server fault.
    `    if (err instanceof ${T.HTTPException}) { ${renderHonoLogCall("clientError", "error: err.message, status: err.status")} return ${T.answerProblem}(c, err.status, ${T.frameworkProblemFields}(err.status, err.message), { "x-request-id": traceId }); }`,
  );
  // The unhandled tail — the same catalog event, at the same level, as the
  // aggregate router's (`internal_error`), so both routers' 500s land in one
  // stream with one schema rather than one structured line and one raw dump.
  body.push(
    `    ${renderHonoLogCall("internalError", `error: err instanceof Error ? err.message : String(err), status: ${wireStatus("internal")}`)}`,
  );
  body.push(
    `    return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId });`,
  );
  body.push(`  });`);
  body.push("");
  body.push(`  return app;`);
  body.push(`}`);

  // In-process event dispatch (channels.md): for every channel-routed
  // `on(e: Event)` reactor / event-triggered `create(e: Event) by` starter
  // (`ctx.eventSubscriptions`, the enrich join), emit a handler function plus
  // a `createInProcessDispatcher(db)` factory that routes each emitted
  // `DomainEvent` to its subscribers.  Absent any subscription this block is
  // skipped entirely, so a channel-less project's `http/workflows.ts` stays
  // byte-identical (and `createApp` keeps the Noop dispatcher).
  if (ctx.eventSubscriptions.length > 0) {
    body.push("");
    body.push(
      ...emitSubscriptionHandlers(
        ctx,
        tables,
        bodies,
        usingMikro,
        carriesOrigin,
        receivesDurable,
        sys,
        sentRecords,
        delivery,
        durable,
        databaseOf,
        noticed,
        settles,
        queued,
      ),
    );
  } else if (durable.size > 0) {
    // PRODUCER-ONLY, but this context HAS a workflow — so the early return to
    // `buildProducerOutboxFile` above did not fire, and the branch that would
    // have emitted the machinery (`emitSubscriptionHandlers`) is skipped
    // because there is no reactor.  Neither path ran, while `index.ts` and
    // `http/index.ts` import and call all three factories unconditionally:
    // both key off "this context has durable events", not "it has a reactor"
    // (`emit.ts` ~L1794, `routes.ts` ~L255).  Emitter condition ≠ reference
    // condition, so `tsc` failed with TS2304 + three TS2305 on a model that
    // validated `0 error(s)` — the ordinary "this service publishes, that one
    // consumes" saga, which is uncompilable the moment the producer also owns
    // one workflow.
    //
    // Same two emissions `buildProducerOutboxFile` makes for the workflow-LESS
    // shape, in the same order: an empty in-process fan-out plus the outbox.
    // The file's imports are derived from the body text below, so they pick
    // these up without a second hard-coded import list.
    body.push("");
    body.push(...emitDispatcherFactory(new Map(), new Map(), new Map(), usingMikro));
    body.push("");
    body.push(
      ...emitOutboxMachinery(
        tables,
        durable,
        usingMikro,
        carriesOrigin,
        delivery,
        [ctx],
        sys,
        false,
        queued,
      ),
    );
  }
  // Every name another module declares is a reference: the finalizer writes each
  // slot's import from the ones that survive.
  const lines = [
    "// Auto-generated.  Do not edit by hand.",
    `import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";`,
    tsImportSlot(NODE_MODULES.problemDetails),
    tsImportSlot("hono/http-exception"),
    tsImportSlot(NODE_MODULES.libSchemas),
    tsImportSlot(barrel("ids")),
    tsImportSlot(NODE_MODULES.errors),
    tsImportSlot(barrel("events")),
    tsImportSlot(NODE_MODULES.realtime),
    ...WORKFLOW_RUNTIME_SLOTS,
    tsImportSlot(barrel("value-objects")),
    tsImportSlot(barrel("services")),
    "",
    tsDeclSlot(enumSchemaDecls(enumPool(ctx))),
    tsDeclSlot(valueObjectSchemaDecls(valueObjectPool(ctx), { decimal: "exact" })),
    tsDeclSlot(schemas, [""]),
    ...body,
  ];
  return {
    host: dropUnusedModuleDecls(declareLocals(`${lines.join("\n")}\n`, NODE_FILES.workflows)),
    bodies: [...bodies.values()].filter((b) => b.lines.length > 0),
  };
}

/** Where the runtime imports of a workflows file stand: its rows, its log, its
 *  frames and its keys. */
const WORKFLOW_RUNTIME_SLOTS = [
  "decimal.js",
  "drizzle-orm/node-postgres",
  "@mikro-orm/postgresql",
  barrel("entities"),
  "drizzle-orm",
  obsModule("log"),
  obsModule("als"),
  authModule("middleware"),
  "node:crypto",
  barrel("schema"),
].map((m) => tsImportSlot(m));

/** Emit the in-process subscription handlers + the `createInProcessDispatcher`
 *  factory for a context that has channel-routed subscriptions. */
function emitSubscriptionHandlers(
  ctx: EnrichedBoundedContextIR,
  tables: SystemTables,
  /** Takes each reactor's and starter's function, in its workflow's module. */
  bodies: ReadonlyMap<string, WorkflowBodies>,
  /** `persistence: mikroorm` — emit the correlation-state store + `db` param
   *  types against the MikroORM EntityManager.  Default false → drizzle. */
  usingMikro = false,
  /** Durable events carry their event origin through the outbox (ruling D1)
   *  — see `buildWorkflowsFile`. */
  carriesOrigin = false,
  receivesDurable: boolean = contextReceivesDurable(ctx),
  sys?: SystemIR,
  records: ReadonlyMap<string, SentRecord> = new Map(),
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  durable: ReadonlySet<string> = durableEventTypes(ctx),
  /** The database a workflow's reactors run on, on a deployable with several. */
  databaseOf: (wf: WorkflowIR) => string | undefined = () => undefined,
  noticed: ReadonlySet<string> = new Set(),
  settles = false,
  queued: ReadonlySet<string> = new Set(),
): string[] {
  const subs = ctx.eventSubscriptions;
  const out: string[] = [];
  // Group handler names by event type for the dispatcher switch.
  const byEvent = new Map<string, string[]>();
  // Why each handler runs, by handler name (`reactionWhy`).
  const whys = new Map<string, string>();
  // The delivery row each handler is the listener of, by handler name.
  const destinations = new Map<string, string>();
  // How the dispatcher spells each handler, by handler name.
  const calls = new Map<string, string>();
  // The command each handler runs in, by handler name (`command-entry.ts`).
  const commands = new Map<string, string>();
  const handlerOf = (s: EventSubscriptionIR): string =>
    handlerName(s.workflow, s.trigger, s.event, subscriptionOrdinal(s, subs));
  const commandOf = (s: EventSubscriptionIR): string | undefined =>
    commandNameIn(ctx, {
      kind: s.trigger === "on" ? "reactor" : "workflowEventStart",
      owner: { workflow: s.workflow },
      trigger: { via: "event", event: s.event },
    });
  for (const sub of subs) {
    const wf = ctx.workflows.find((w) => w.name === sub.workflow);
    if (!wf) continue;
    // A reactor its workflow's starter runs (`continuations`) is a body of
    // that listener: no transaction, claim or dispatch of its own.
    const continues = isContinuation(wf, sub, subs);
    const started: StartedInstance = {
      guarded: sub.trigger === "create" && starterSharesEvent(wf, sub.event),
      reactors: continuations(wf, sub, subs).map((s) => ({
        fn: handlerOf(s),
        command: commandOf(s),
      })),
    };
    const handler = subscriptionHandler(wf, sub, subscriptionOrdinal(sub, subs, true));
    if (!handler) continue;
    const { statements, correlation } = handler;
    const fn = handlerOf(sub);
    const isolation = bodyIsolation({ kind: "reaction", wf }, ctx, sys).level;
    const handlerKey = workflowConsumerKey(sys, ctx, sub, subs);
    const own = bodies.get(wf.name)!;
    addBody(
      own,
      wf.eventSourced
        ? emitEventSourcedHandlerFn(
            fn,
            wf,
            sub.trigger,
            sub.event,
            sub.param,
            correlation,
            statements,
            ctx,
            started,
            continues,
            own.fragments,
            reactionBoundary(wf, receivesDurable).claimsInbox ? handlerKey : undefined,
            handlerKey,
            records,
            isolation,
            databaseOf(wf),
            sys,
            noticed.has(wf.name),
          )
        : emitHandlerFn(
            fn,
            wf,
            sub.trigger,
            sub.event,
            sub.param,
            correlation,
            statements,
            ctx,
            started,
            continues,
            reactionBoundary(wf, receivesDurable).claimsInbox ? handlerKey : undefined,
            handlerKey,
            own.fragments,
            records,
            isolation,
            databaseOf(wf),
            sys,
            noticed.has(wf.name),
          ),
    );
    if (continues) continue;
    calls.set(fn, ref(tsNamed(workflowModule(own.context, wf.name), fn)));
    const list = byEvent.get(sub.event) ?? [];
    list.push(fn);
    byEvent.set(sub.event, list);
    whys.set(fn, reactionWhy(wf, sub.trigger, sub.event));
    const command = commandOf(sub);
    if (command !== undefined) commands.set(fn, command);
    const row = (delivery.get(sub.event) ?? []).find((r) => r.subscription === sub);
    if (row) destinations.set(fn, row.destination);
  }
  out.push(
    ...emitDispatcherFactory(
      byEvent,
      calls,
      whys,
      usingMikro,
      delivery.size > 0 ? destinations : undefined,
      // Every reactor the dispatcher runs inline runs as the system principal.
      // On drizzle a durable event reaches it only from the relay, which
      // already opened that frame; an event carried only by ephemeral
      // channels is dispatched inline and needs its own.
      carriesOrigin ? (event) => usingMikro || !durable.has(event) : () => false,
      commands,
      carriesOrigin && sys !== undefined ? orglessEventNames(sys, ctx.events) : new Set(),
      settles,
    ),
  );
  if (durable.size > 0) {
    out.push("");
    out.push(
      ...emitOutboxMachinery(
        tables,
        durable,
        usingMikro,
        carriesOrigin,
        delivery,
        [ctx],
        sys,
        settles,
        queued,
      ),
    );
  }
  return out;
}

/** The in-process dispatcher: a `DomainEventDispatcher` whose `dispatch`
 *  switches on `event.type` and fans each event out to its handlers, passing
 *  itself so a handler's own emits re-enter.  `createApp` installs this as the
 *  default dispatcher (replacing Noop) when the context has subscriptions. */
/** Workflow-less durable-broker PRODUCER shape (M-T4.4): the
 *  deployable hosts no reactor, but its durable events ride a broker-bound
 *  `queue`/`work` channel — the outbox must capture them (routes wire
 *  `createOutboxDispatcher`) and the relay publishes them on drain
 *  (index.ts wraps the relay dispatcher in the channel tee).  The
 *  in-process dispatcher is the empty fan-out.  A workflow-less context
 *  with no durable events keeps returning "" (byte-identical). */
function buildProducerOutboxFile(
  ctx: EnrichedBoundedContextIR,
  tables: SystemTables,
  usingMikro = false,
  carriesOrigin = false,
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  durable: ReadonlySet<string> = durableEventTypes(ctx),
  queued: ReadonlySet<string> = new Set(),
): string {
  if (durable.size === 0) return "";
  return `${[
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot(barrel("events")),
    ...WORKFLOW_RUNTIME_SLOTS,
    "",
    ...emitDispatcherFactory(new Map(), new Map(), new Map(), usingMikro),
    "",
    ...emitOutboxMachinery(
      tables,
      durable,
      usingMikro,
      carriesOrigin,
      delivery,
      [ctx],
      undefined,
      false,
      queued,
    ),
  ].join("\n")}\n`;
}

function emitDispatcherFactory(
  byEvent: Map<string, string[]>,
  /** Each handler as the dispatcher spells it: imported from its workflow's module. */
  calls: ReadonlyMap<string, string>,
  whys: ReadonlyMap<string, string>,
  usingMikro = false,
  /** With an outbox: each handler's delivery-row destination.  A relayed
   *  event names its row's destination and runs only that handler; an inline
   *  dispatch names none and runs every handler. */
  destinations?: ReadonlyMap<string, string>,
  /** Whether a reactor to `event` runs in a frame of its own whose principal
   *  is the system principal of the dispatching frame (ruling D1), as a
   *  relayed delivery does: audit and history rows it writes name the system
   *  principal `causedBy` the caller, never the caller.  The dispatching
   *  frame of an event raised in another tenant is the tenant it was raised in
   *  (`runAsRaised` at the dispatch site), so the reactor runs there, with
   *  no user. */
  systemFrame: (event: string) => boolean = () => false,
  /** The command each handler runs in, by handler name; a handler absent
   *  from it runs in none. */
  commands: ReadonlyMap<string, string> = new Map(),
  /** The tenant-less (shared) events: a reaction to one runs in a frame of its
   *  own whose principal is the system principal with no tenant
   *  (docs/tenancy.md → "Tenant-less bodies"), whichever tenant raised it. */
  orgless: ReadonlySet<string> = new Set(),
  settles = false,
): string[] {
  const [settle, settled] = settlingUnit(settles);
  const out: string[] = [];
  // Reactor failure isolation (H-28, workflow.md § "Reactor failures").  The
  // request path dispatches AFTER the command committed, so a reactor throw
  // must not turn that committed command into an error the client then
  // retries into the state gate.  `isolateReactorFailures` (set by `createApp`
  // and the boot script's request-path instance) runs each handler on its
  // own and logs its failure `reactor_failed` instead of rethrowing it.  No
  // inline retry: a reactor's side effects (a sent mail) are not idempotent,
  // and redelivery is what a DURABLE channel's outbox relay is for.  The
  // DEFAULT stays throwing — the relay, broker consumers and the timer
  // scheduler drive this same factory and need the throw for their own
  // retry / redelivery / dead-letter bookkeeping.
  const hasHandlers = byEvent.size > 0;
  out.push(`export interface InProcessDispatchOptions {`);
  out.push(`  /** Log + swallow a reactor's failure instead of rethrowing it. */`);
  out.push(`  isolateReactorFailures?: boolean;`);
  // Declared with no handler too: boot passes it to every factory.
  out.push(`  /** The dispatcher a reactor raises its own events through, over this one:`);
  out.push(`   *  the boot script's captures them in the outbox and publishes them.`);
  out.push(`   *  Absent, they are delivered in-process. */`);
  out.push(`  raise?: (self: ${TT.DomainEventDispatcher}) => ${TT.DomainEventDispatcher};`);
  out.push(`}`);
  out.push(``);
  if (hasHandlers) {
    out.push(`async function runReactor(`);
    out.push(`  opts: InProcessDispatchOptions,`);
    out.push(`  handler: string,`);
    out.push(`  event: ${TT.Events}.DomainEvent,`);
    out.push(`  run: () => Promise<void>,`);
    out.push(`): Promise<void> {`);
    out.push(`  if (!opts.isolateReactorFailures) return run();`);
    out.push(`  try {`);
    out.push(`    await run();`);
    out.push(`  } catch (err) {`);
    out.push(
      `    const eventId = (event as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? ${T.randomUUID}();`,
    );
    out.push(
      `    ${storeLog("reactorFailed", "handler, event_type: event.type, event_id: eventId, error: err instanceof Error ? err.message : String(err)")}`,
    );
    out.push(`  }`);
    out.push(`}`);
    out.push(``);
  }
  out.push(`export function createInProcessDispatcher(`);
  out.push(`  db: ${wfDbType(usingMikro)},`);
  out.push(`  ${hasHandlers ? "opts" : "_opts"}: InProcessDispatchOptions = {},`);
  out.push(`): ${TT.DomainEventDispatcher} {`);
  out.push(`  const dispatcher: ${TT.DomainEventDispatcher} = {`);
  out.push(`    async dispatch(event: ${TT.Events}.DomainEvent): Promise<void> {`);
  out.push(`      switch (event.type) {`);
  for (const [event, fns] of byEvent) {
    out.push(`        case "${event}": {`);
    out.push(`          const raised = opts.raise?.(dispatcher) ?? dispatcher;`);
    if (destinations)
      out.push(
        `          const __destination = (event as { ${DELIVERY_ENVELOPE.destinationKey}?: string }).${DELIVERY_ENVELOPE.destinationKey};`,
      );
    for (const fn of fns) {
      const command = commands.get(fn);
      const reacting = ref(tsNamed(NODE_MODULES.reactions, "reacting"));
      const reaction = `${reacting}(db, raised, ${JSON.stringify(whys.get(fn))}, (work) => ${calls.get(fn)}(work, event))`;
      const call =
        command === undefined
          ? reaction
          : `${ref(tsNamed(obsModule("command"), "runCommand"))}(${JSON.stringify(command)}, () => ${reaction})`;
      const frame = orgless.has(event)
        ? `${T.runAsEventOrigin}(${ref(tsNamed(authModule("middleware"), "orglessOrigin"))}(${T.currentEventOrigin}()), () => ${call})`
        : systemFrame(event)
          ? `${T.runAsEventOrigin}(${T.currentEventOrigin}(), () => ${call})`
          : call;
      const run = `await runReactor(opts, "${fn}", event, () => ${settle}${frame}${settled});`;
      if (!destinations) {
        out.push(`          ${run}`);
        continue;
      }
      const dest = destinations.get(fn);
      out.push(
        dest === undefined
          ? `          if (__destination === undefined) ${run}`
          : `          if (__destination === undefined || __destination === ${JSON.stringify(dest)}) ${run}`,
      );
    }
    out.push(`          break;`);
    out.push(`        }`);
  }
  out.push(`        default:`);
  out.push(`          break;`);
  out.push(`      }`);
  out.push(`    },`);
  out.push(`  };`);
  out.push(`  return dispatcher;`);
  out.push(`}`);
  return out;
}
