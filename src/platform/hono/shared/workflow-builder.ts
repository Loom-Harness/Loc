import { ref, spellMarkers } from "../../../generator/_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoLogCall, renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { requestComponentNamer } from "../../../generator/_openapi/request-component-names.js";
import {
  discriminatedUnionZod,
  opUnionResponses,
  type UnionMemberField,
  unionMemberObjects,
} from "../../../generator/_payload/union-wire.js";
import { PG_FOREIGN_KEY_VIOLATION } from "../../../generator/_persistence/pg-sqlstate.js";
import type { OpFragment } from "../../../generator/typescript/emit/aggregate.js";
import { MIKRO_OUTBOX_ROW_CLASS } from "../../../generator/typescript/emit/mikroorm.js";
import {
  aggregateModule,
  authModule,
  barrel,
  historyStoreModule,
  NODE_MODULES,
  obsModule,
  repositoryModule,
  resourceModule,
} from "../../../generator/typescript/layout.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { savePreconditionArmLines } from "../../../generator/typescript/save-precondition-arm.js";
import { refsTsSymbol, T, TT } from "../../../generator/typescript/ts-symbols.js";
import { domainFloorAnswer } from "../../../generator/typescript/value-object-problem.js";
import { DELIVERY_ENVELOPE, type DeliveryRow } from "../../../ir/plan/delivery.js";
import { servesDerivedRoute } from "../../../ir/plan/derived-surface.js";
import { apiCallSteps } from "../../../ir/plan/effect-key.js";
import { orglessEventNames } from "../../../ir/plan/event-org.js";
import {
  bodyIsolation,
  contextReceivesDurable,
  continuations,
  isContinuation,
  reactionBoundary,
  resourceCalls,
  starterSharesEvent,
  subscriptionHandler,
  subscriptionOrdinal,
  workflowConsumerKey,
} from "../../../ir/plan/index.js";
import { UPSTREAM_FAILED } from "../../../ir/plan/ports.js";
import { RATE_LIMITED_STATUS } from "../../../ir/plan/rate-limit.js";
import { workflowInstanceRouteStatuses } from "../../../ir/plan/read-route-status.js";
import {
  referencedDeleteAnswer,
  workflowsReachDelete,
} from "../../../ir/plan/referenced-delete.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { contextsCallUpstream } from "../../../ir/plan/upstream-answer.js";
import { workflowRequestParams } from "../../../ir/plan/workflow-request.js";
import { startAnswer, type WorkflowStart } from "../../../ir/plan/workflow-start.js";
import type {
  BoundedContextIR,
  EnrichedBoundedContextIR,
  EventSubscriptionIR,
  IsolationLevel,
  SystemIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import {
  aggregatesHaveUniqueKeys,
  aggregatesNeedConcurrency,
} from "../../../ir/util/aggregate-flags.js";
import { durableEventTypes } from "../../../ir/util/channels.js";
import {
  collectReachableTypes,
  enumPool,
  orderValueObjectsByDependency,
  valueObjectPool,
} from "../../../ir/util/reachable-types.js";
import { wireCode, wireFixedDetail, wireStatus, wireTitle } from "../../../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
  commandStarts,
  emitsCommandRoute,
  workflowRunPath,
} from "../../../ir/util/workflow-command-route.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { commandNameIn } from "./command-entry.js";
import { writesCanTripDanglingReference } from "./dangling-reference.js";
import { nodeHasDomainFloorAnswer } from "./domain-floor.js";
import { rateLimitArmLines } from "./error-ladder.js";
import { instanceAnswer, servedInstanceReads } from "./instance-answer.js";
import { recordSchemaDecl } from "./record-body.js";
import { referencedDeleteArmLines } from "./referenced-delete.js";
import { emitWireSchema, zodFor, zodForResponse, zodForResponseInner } from "./routes-builder.js";
import { voSchemaFields } from "./wire-schema-decls.js";
import {
  emitInstanceReaders,
  emitInstanceResponseSchemas,
  emitInstanceRoutes,
} from "./workflow/instances.js";
import {
  emitOutboxMachinery,
  relayRevivedEnums,
  relayRevivedValueObjects,
} from "./workflow/outbox.js";
import {
  emitEventSourcedHandlerFn,
  emitHandlerFn,
  type StartedInstance,
} from "./workflow/reactors.js";
import {
  requestPayloads,
  requestUnions,
  workflowSchemaSeeds,
  zodForWorkflowParam,
} from "./workflow/request.js";
import {
  createBodyStmts,
  emitWorkflowFnHelpers,
  emitWorkflowRoute,
  startTakesRecord,
} from "./workflow/route.js";
import { handlerName, settlingUnit, wfDbType, workflowBodyStmts } from "./workflow/shared.js";
import { type SentRecord, sendOnDatabaseLines } from "./workflow-send-builder.js";

export { type CountedEntry, countedEntryLines, takeLine } from "./workflow/counted.js";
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
  dispatchWorkflowEvents,
  mergeHandlerReadRepoRepos,
  NO_CROSS_ORG,
  type RepoHandle,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  sendsNeedUser,
  startUsesUser,
  transactionOpts,
} from "./workflow/shared.js";
export { carriedLetLines, honoWorkflowStmtTarget } from "./workflow/statements.js";

export type { SentRecord } from "./workflow-send-builder.js";

// ---------------------------------------------------------------------------
// Hono workflow emission.
//
// Per context with at least one workflow, emits `http/workflows.ts`:
//   - one `app.openapi(createRoute({...}), async (c) => { ... })`
//     per workflow, mounted at POST `/<snake_workflow>` (the /workflows
//     prefix is added by `http/index.ts:createApp` via `app.route`).
//   - the handler:
//       * validates body via the per-workflow Zod request schema
//       * runs preconditions → DomainError
//       * loads / creates aggregates, invokes ops in declaration order
//       * collects workflow events into a local list
//       * for non-transactional: instantiates repos on `db`, awaits
//         each save in declaration order, then dispatches events
//       * for transactional: wraps body+saves in
//         `db.transaction(async (tx) => {...})`; the repositories get a
//         `deferredDispatcher` so aggregate events buffer instead of
//         dispatching per save, and both they and the workflow's own
//         events dispatch after the callback returns successfully (so
//         rollbacks discard them)
//
// Repositories are constructed inline (`openRepository`)
// rather than passed in — keeps the route function self-contained
// and matches how aggregate-routes wire their own repos.
// ---------------------------------------------------------------------------

export function buildWorkflowsFile(
  ctx: EnrichedBoundedContextIR,
  /** Where the deployable keeps its system tables. */
  tables: SystemTables,
  /** resourceName → sourceType, so resource-op verb helpers can be
   *  imported from `../resources/<sourceType>`. */
  resourceSourceTypes: Map<string, string> = new Map(),
  /** Source-map (workflow-body statement regions) — allocated by
   *  the caller (`src/platform/hono/shared/emit.ts`) ONLY when a recorder is
   *  present, so a no-`--sourcemap` run pays no per-statement bookkeeping
   *  cost.  `http/workflows.ts` pools every workflow's command route AND its
   *  reactor/starter handlers, so it never gets a `sourcemap.file(...)`
   *  whole-file region (mirrors the Elixir pooled-file precedent) — these
   *  fragment-only statement regions are the only mapping this file gets. */
  opFragments?: OpFragment[],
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
   *  with: its own `transactional(<level>)`, else its OWNING context's state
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
  /** The member of the principal naming the tenant it works in; absent without
   *  a tenancy. */
  tenantMember?: string,
): string {
  if (ctx.workflows.length === 0)
    return buildProducerOutboxFile(ctx, tables, usingMikro, carriesOrigin, delivery, durable);
  // Build the body first; imports are derived from what the body actually
  // references (keeps the generated import line free of dead names per the
  // generated-code Biome gate). Aggregate / repository / VO / enum imports
  // are all conditional on appearing in the body text.
  // Import candidates are gathered from the facade body PLUS the reactor /
  // event-create handler bodies (which this file now also emits).  The final
  // import list is still the intersection with the emitted text below, so a
  // candidate that isn't actually referenced is dropped — keeping a
  // subscription-free project byte-identical.
  const usedVOs = [
    ...new Set([
      ...valueObjectPool(ctx).map((v) => v.name),
      ...relayRevivedValueObjects(durable, [ctx]),
    ]),
  ];
  const usedEnums = enumPool(ctx).map((e) => e.name);
  const valueObjectImport = [...usedVOs, ...usedEnums];

  const body: string[] = [];

  // Wire-schema declarations for every VO / enum a workflow param
  // references.  Without these, `zodFor(p.type)` below emits a bare
  // `MoneySchema` reference that's not in scope — esbuild bundles
  // the file anyway (it doesn't fail on undefined identifiers) but
  // module evaluation throws `ReferenceError: MoneySchema is not
  // defined` at runtime Boot.  Each per-aggregate routes file emits
  // its own copies independently; the bundle ends up with renamed
  // duplicates (`MoneySchema`, `MoneySchema2`) which is fine —
  // they're scoped per emitted file.
  const workflowVOs = collectUsedValueObjects(ctx);
  const workflowEnumsUsed = collectUsedEnums(ctx);
  for (const e of workflowEnumsUsed) {
    const values = e.values.map((v) => `"${v}"`).join(", ");
    body.push(`const ${e.name}Schema = z.enum([${values}]).openapi("${e.name}");`);
  }
  for (const vo of workflowVOs) {
    body.push(
      ...emitWireSchema(
        `const ${vo.name}Schema`,
        `${vo.name}`,
        voSchemaFields(vo),
        vo.invariants,
        new Set(voSchemaFields(vo).map((f) => f.name)),
        // Exact decimal refines: this file's decimal.js import is body-scanned.
        "exact",
      ),
    );
  }
  // Wire schemas for every declared record PAYLOAD a workflow param names —
  // the `create(c: FileClaim)` explicit-command form (`docs/workflow.md`,
  // `docs/payloads.md` §1).  A payload lowers to an `entity` TypeIR, whose
  // request-side zod arm is `z.unknown()`; without a real schema here the
  // request body carried NO contract and every downstream `c.<field>` read was
  // `TS18046: 'c' is of type 'unknown'` (#2864 D7/T2).  The component is named
  // `<Payload>Response` because that is the spelling .NET / java / python /
  // elixir already reference from their own request DTOs (their shared
  // wire-type mappers render an `entity` as `<Name>Response`), so all five
  // backends publish ONE component name for this shape.
  const workflowPayloads = requestPayloads(ctx);
  for (const pl of workflowPayloads) {
    body.push(
      ...emitWireSchema(
        `const ${pl.name}Response`,
        `${pl.name}Response`,
        pl.fields.map((f) => ({ name: f.name, base: zodFor(f.type), optional: f.optional })),
        [],
        new Set(pl.fields.map((f) => f.name)),
      ),
    );
  }
  const workflowUnions = requestUnions(ctx);
  for (const u of workflowUnions) body.push(recordSchemaDecl(u, ctx));
  if (
    workflowVOs.length +
      workflowEnumsUsed.length +
      workflowPayloads.length +
      workflowUnions.length >
    0
  ) {
    body.push("");
  }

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
  {
    const seen = new Set<string>();
    const fieldZod = (f: UnionMemberField): string =>
      f.isId ? "z.string()" : zodForResponse(f.type, f.optional);
    for (const { wf } of starting) {
      const r = commandCreateResult(wf);
      if (r?.type.kind !== "union" || !commandCreateEntryResult(wf)) continue;
      const split = opUnionResponses(r.type.variants, ctx);
      if (!seen.has(split.successName)) {
        seen.add(split.successName);
        const members = unionMemberObjects(split.success, fieldZod, zodForResponseInner);
        body.push(
          `const ${split.successName} = ${discriminatedUnionZod(members)}.openapi("${split.successName}");`,
        );
      }
      for (const arm of split.errors) {
        if (seen.has(arm.problemName)) continue;
        seen.add(arm.problemName);
        const fields = arm.fields.map((f) => `${f.name}: ${fieldZod(f)}`).join(", ");
        body.push(
          `const ${arm.problemName} = ${T.ProblemDetails}.extend({ ${fields} }).openapi("${arm.problemName}");`,
        );
      }
    }
  }
  // RFC 7807 ProblemDetails (with §3.2 `errors[]` extension for validation
  // failures) lives in `http/problem-details.ts` — imported at the top of
  // this file.  Same Zod schema instance referenced in every router so
  // OpenAPI dedupes the component definition.
  body.push("");

  // A context whose only workflows are event-sourced sagas (invoked via the
  // dispatcher, never an HTTP route) emits an empty `workflowsRoutes` router
  // when none expose instance reads.  Underscore the then-unused `db` /
  // `events` params so the generated-code lint stays clean; a context with any
  // route keeps them (and stays byte-identical).
  // Workflow `function` helpers — a workflow body is not a class, so each
  // helper is a module-scoped function namespaced by its workflow (workflows
  // share this file).  Pure over its params (the IR validator forbids `this`),
  // called from any of the workflow's handler bodies as `<wf><fn>(args)`.
  for (const wf of ctx.workflows) {
    const helpers = emitWorkflowFnHelpers(wf);
    if (helpers.length > 0) {
      body.push(...helpers);
      body.push("");
    }
  }

  // The instance readers — module scope, so the instance routes below and a
  // query handler's `W.instances()` / `W.instance(k)` read through one body.
  for (const wf of ctx.workflows) {
    if (!wf.instanceWireShape) continue;
    body.push(...emitInstanceReaders(wf, usingMikro, tenantMember), "");
  }

  // A derived workflow route is mounted only where the deployable serves it
  // (`servesDerivedRoute`): an api covers the context and no explicit route
  // owns the slot.
  const commandRouted = (wf: WorkflowIR): boolean =>
    emitsCommandRoute(wf) &&
    servesDerivedRoute(ctx, "post", `${API_BASE_PATH}${workflowRunPath(wf)}`);
  const instanceRoutes = (wf: WorkflowIR) => servedInstanceReads(wf, ctx);
  const contextOf = (workflow: string): string => resolveContext?.(workflow) ?? ctx.name;
  const hasHttpRoutes =
    starting.some((s) => commandRouted(s.wf)) ||
    ctx.workflows.some((w) => {
      const inst = instanceRoutes(w);
      return inst.list || inst.byId;
    });
  // Each start a send or a route reaches: the create's body as its record's
  // `dispatch<Record>`, run on the caller's handle.
  for (const start of starts) {
    const sent = sentRecords.get(`${start.context}.${start.record}`);
    if (!sent) {
      throw new Error(`workflow start ${start.context}.${start.record} has no dispatch entry`);
    }
    body.push(
      ...emitWorkflowRoute({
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
          recordTs: `{ ${sent.fields.map((f) => `${f.name}: ${renderTsType(f.type)}`).join("; ")} }`,
          ...(startTakesRecord(start) ? { whole: start.create.params[0]!.name } : {}),
          usesUser: sent.usesUser,
          answer: startAnswer(start),
        },
        database: databaseOf(start.body),
        sys,
        announced: noticed.has(start.body.name),
        tenantMember,
      }),
      "",
    );
  }
  body.push(`export function workflowsRoutes(`);
  body.push(`  ${hasHttpRoutes ? "db" : "_db"}: ${wfDbType(usingMikro)},`);
  body.push(`  ${hasHttpRoutes ? "events" : "_events"}: ${TT.DomainEventDispatcher},`);
  body.push(`): ${T.OpenAPIHono} {`);
  // `newApp()` from `./problem-details` pre-wires the validation hook
  // that maps Zod parse failures to 422 ProblemDetails with `errors[]`.
  body.push(`  const app = newApp();`);
  body.push("");

  for (const { wf, beside } of starting) {
    if (!commandRouted(wf)) continue;
    const database = databaseOf(wf);
    const route = emitWorkflowRoute({
      wf,
      ctx,
      reqName: reqNameFor({ kind: "workflow", workflow: wf.name, create: beside }),
      opFragments,
      usingMikro,
      level: resolveIsolation(wf),
      records: sentRecords,
      home: contextOf(wf.name),
      durable,
      database,
      sys,
      announced: noticed.has(wf.name),
      tenantMember,
      beside,
    }).map((l) => `  ${l}`);
    // On a deployable with several databases the route runs on its workflow's
    // own: its handle parameter shadows the router's, taken through
    // `onDatabase`.
    body.push(
      ...(database === undefined
        ? route
        : [`  ((db) => {`, ...route.map((l) => `  ${l}`), `  })(${ownHandle(database, "db")});`]),
    );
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

  body.push(`  app.onError((err, c) => {`);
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
    `    const problem = (status: ${wfProblemUnion}, title: string, detail: string, code: string, params?: Record<string, unknown>) => c.body(JSON.stringify({ type: "about:blank", title, status, detail, instance: c.req.path, code, ...problemParams(code, c.req.path, params) }), status, { "content-type": "application/problem+json", "x-request-id": traceId });`,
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
    `    if (err instanceof ${T.DisallowedError}) return problem(${wfDisallowedStatus}, ${JSON.stringify(wireTitle("state-gate"))}, err.message, ${JSON.stringify(wireCode("state-gate"))});`,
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
  if (writesCanTripDanglingReference(ctx.aggregates)) {
    body.push(
      `    if (err && typeof err === "object" && (((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === ${JSON.stringify(PG_FOREIGN_KEY_VIOLATION)})) return problem(${wfDomainStatus}, ${JSON.stringify(wireTitle("domain-floor", ctx.structuralErrorStatuses))}, ${JSON.stringify(wireFixedDetail("dangling-reference"))}, ${JSON.stringify(wireCode("dangling-reference"))});`,
    );
  }
  if (wfHasUniqueKeys) {
    body.push(
      // PG unique_violation — SQLSTATE read off `err` AND `err.cause` (drizzle
      // v5 wraps the driver error), same as the aggregate router.
      `    if (err && typeof err === "object" && (((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === "23505")) return problem(${wfUniquenessStatus}, ${JSON.stringify(wireTitle("unique-conflict"))}, ${JSON.stringify(wireFixedDetail("unique-conflict"))}, ${JSON.stringify(wireCode("unique-conflict"))});`,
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
    // FRAMEWORK fault, not a domain one — hono raises `HTTPException` for the
    // faults it detects itself (a malformed JSON body is the common one, at
    // 400).  Without this arm it falls past every domain check into the
    // generic 500 below, reporting a CLIENT fault as a server fault.
    `    if (err instanceof ${T.HTTPException}) { ${renderHonoLogCall("clientError", "error: err.message, status: err.status")} return c.body(frameworkProblemBody(err.status, err.message, c.req.path), err.status, { "content-type": "application/problem+json", "x-request-id": traceId }); }`,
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
        opFragments,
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
        tenantMember,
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
    body.push(...emitDispatcherFactory(new Map(), usingMikro));
    body.push("");
    body.push(
      ...emitOutboxMachinery(tables, durable, usingMikro, carriesOrigin, delivery, [ctx], sys),
    );
  }
  // A body that sends to another database runs each such send through
  // `sendOnDatabase`.
  if (body.some((l) => /(?<!\.)\bsendOnDatabase\(/.test(l)))
    body.push("", ...sendOnDatabaseLines(tables), "");
  // Now derive imports from what the body actually references.
  const rawBodyStr = body.join("\n");
  // Strip string contents before scanning so symbols mentioned only in
  // string literals (e.g. .openapi("Name")) don't count as references.
  const stripLiterals = (src: string): string => blankTsLiterals(src);
  const bodyStr = stripLiterals(rawBodyStr);
  const hasRef = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(bodyStr);
  // The names a model type can also take are referenced through their symbols
  // (`ts-symbols.ts`): an import scan reads them off the spelled text.
  const symbolStr = stripLiterals(spellMarkers(rawBodyStr));
  const hasSymbolRef = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(symbolStr);
  const errorClasses = [
    "DomainError",
    "AggregateNotFoundError",
    "DisallowedError",
    "ForbiddenError",
    "ExternHandlerError",
    "ConcurrencyError",
    "SavePreconditionError",
    "ReferencedInUseError",
  ].filter(hasSymbolRef);
  const usesEvents = /\bEvents\.\w/.test(bodyStr);
  const usesSchema = /\bschema\.\w/.test(bodyStr) || hasSymbolRef("NodePgDatabase");
  const usesDb = hasSymbolRef("NodePgDatabase");
  const usesDispatcher = hasSymbolRef("DomainEventDispatcher");
  // Candidate aggregate / repository imports: EVERY aggregate in the
  // (possibly multi-context) merged deployable, filtered to what the body
  // actually references.  `aggsTouched` only captures factory-let /
  // repo-let statements, so a retrieval-driven repo from another hosted
  // context (`new StockItemRepository(...)` for a `runItemsToRecount`
  // spec) was never imported — `tsc` then fails with "Cannot find name
  // 'StockItemRepository'".  Scanning the full aggregate set keeps the
  // import line correct across context boundaries; the body-text filter
  // still drops anything not referenced so the file stays dead-import-free.
  const allAggNames = ctx.aggregates.map((a) => a.name);
  const aggsReferenced = allAggNames.filter((n) =>
    new RegExp(`\\bnew\\s+${n}\\(|\\b${n}\\.\\w|\\binstanceof\\s+${n}\\b`).test(bodyStr),
  );
  const reposReferenced = allAggNames.filter((n) =>
    new RegExp(`\\bnew\\s+${n}Repository\\(`).test(bodyStr),
  );
  const voEnumReferenced = valueObjectImport.filter(hasRef);

  const imports: string[] = [];
  imports.push("// Auto-generated.  Do not edit by hand.");
  // `OpenAPIHono` (the router return type) and `newApp` (the validation-hooked
  // factory) are always referenced; `createRoute` / `z` / `ProblemDetails` only
  // when the router actually emits HTTP routes (an event-sourced-only context
  // emits none).  Conditional on body reference so a routed context stays
  // byte-identical while an ES-only one drops the now-unused names.
  const honoNamed = [
    "OpenAPIHono",
    /(?<!\.)\bcreateRoute\(/.test(bodyStr) ? "createRoute" : null,
    /(?<!\.)\bz\./.test(bodyStr) ? "z" : null,
  ].filter((n): n is string => n !== null);
  imports.push(`import { ${honoNamed.join(", ")} } from "@hono/zod-openapi";`);
  const problemNamed = [
    /\bframeworkProblemBody\b/.test(bodyStr) ? "frameworkProblemBody" : null,
    /(?<!\.)\bProblemDetails\b/.test(symbolStr) ? "ProblemDetails" : null,
    /\bUuidString\b/.test(symbolStr) ? "UuidString" : null,
    "newApp",
    /\bproblemParams\(/.test(symbolStr) ? "problemParams" : null,
    /\brequireJsonContentType\(/.test(bodyStr) ? "requireJsonContentType" : null,
    /\bdomainFloorProblem\(/.test(symbolStr) ? "domainFloorProblem" : null,
  ].filter((n): n is string => n !== null);
  imports.push(`import { ${problemNamed.join(", ")} } from "${NODE_MODULES.problemDetails}";`);
  if (hasSymbolRef("HTTPException"))
    imports.push(`import { HTTPException } from "hono/http-exception";`);
  // A `money` field inside a workflow param's VO / payload wire schema renders
  // as the shared `moneySchema` (the string-encoded decimal every backend
  // publishes).  It lives in `lib/schemas` and every per-aggregate routes file
  // imports it; this file never did, so the schema referenced a free name.
  // Body-scan-gated like every other import here, so a workflow file without a
  // money-carrying param stays byte-identical.
  if (/(?<!\.)\bmoneySchema\b/.test(bodyStr))
    imports.push(`import { moneySchema } from "${NODE_MODULES.libSchemas}";`);
  imports.push(tsImportSlot(barrel("ids")));
  if (errorClasses.length > 0) {
    imports.push(`import { ${errorClasses.join(", ")} } from "${NODE_MODULES.errors}";`);
  }
  if (usesDispatcher)
    imports.push(
      /(?<!\.)\bdeferredDispatcher\(/.test(bodyStr)
        ? `import { deferredDispatcher, type DomainEventDispatcher } from "${barrel("events")}";`
        : `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    );
  if (usesEvents) imports.push(`import type * as Events from "${barrel("events")}";`);
  imports.push(tsImportSlot(NODE_MODULES.realtime));
  // An event-sourced workflow's folded state may carry a money field, whose
  // typed default (`new Decimal(0)`) and arithmetic need decimal.js.
  if (refsTsSymbol(bodyStr, "Decimal")) imports.push(`import Decimal from "decimal.js";`);
  if (usesDb) imports.push(`import type { NodePgDatabase } from "drizzle-orm/node-postgres";`);
  // The outbox drain's row lock under MikroORM.
  const mikroNames = [/(?<!\.)\bLockMode\./.test(bodyStr) ? "LockMode" : ""].filter(
    (n) => n !== "",
  );
  if (mikroNames.length > 0)
    imports.push(`import { ${mikroNames.join(", ")} } from "@mikro-orm/postgresql";`);
  // The mikro outbox tier's capture + drain read/write the `_outbox` Row
  // entity; same body-scan gate.
  const outboxRowReferenced = new RegExp(`\\b${MIKRO_OUTBOX_ROW_CLASS}\\b`).test(bodyStr)
    ? [MIKRO_OUTBOX_ROW_CLASS]
    : [];
  if (outboxRowReferenced.length > 0)
    imports.push(`import { ${outboxRowReferenced.join(", ")} } from "${barrel("entities")}";`);
  // The outbox's reads and writes filter by its columns.
  const drizzleOps = ["and", "asc", "eq", "isNull", "lt"].filter((op) =>
    new RegExp(`(?<!\\.)\\b${op}\\(`).test(bodyStr),
  );
  // The inbox claim is a raw `sql` template; the delivery relay's pick is `sql.raw`.
  if (/(?<!\.)\bsql(`|\.raw\()/.test(bodyStr)) drizzleOps.push("sql");
  if (drizzleOps.length > 0)
    imports.push(`import { ${drizzleOps.join(", ")} } from "drizzle-orm";`);
  // The outbox relay logs event_dead_lettered on the module-scope logger.
  if (/\bbaseLogger\./.test(bodyStr))
    imports.push(`import { baseLogger } from "${obsModule("log")}";`);
  // The reactor drop+log path reads the request-bound logger.
  if (/(?<!\.)\brequestLog\(/.test(bodyStr))
    imports.push(`import { requestLog } from "${obsModule("als")}";`);
  // A reactor that reads the principal binds the system principal (ruling D1).
  const authImports = [
    /(?<!\.)\bcurrentEventOrigin\(/.test(bodyStr) ? "currentEventOrigin" : null,
    /\bEventOrigin\b/.test(bodyStr) ? "type EventOrigin" : null,
    /(?<!\.)\brunAsEventOrigin\(/.test(bodyStr) ? "runAsEventOrigin" : null,
    /(?<!\.)\bsystemPrincipal\(/.test(bodyStr) ? "systemPrincipal" : null,
  ].filter((x): x is string => x !== null);
  if (authImports.length > 0)
    imports.push(`import { ${authImports.join(", ")} } from "${authModule("middleware")}";`);
  // Effect keys, outbox message ids and event ids are fresh UUIDs.
  if (/(?<!\.)\brandomUUID\(/.test(bodyStr))
    imports.push(`import { randomUUID } from "node:crypto";`);
  // `schema` is used as a runtime value (`db.select().from(schema.x)`) only by
  // the outbox's statements; otherwise it's `typeof schema` (a type).
  // `import * as schema` still satisfies `typeof schema`, so the value form is
  // a superset — but stick to `import type` when there are no value uses to
  // keep subscription-free files byte-identical.
  if (usesSchema) {
    const schemaAsValue = /(?:db|tx)\.(?:select|insert|update)\(/.test(bodyStr);
    imports.push(
      schemaAsValue
        ? `import * as schema from "${barrel("schema")}";`
        : `import type * as schema from "${barrel("schema")}";`,
    );
  }
  for (const aggName of aggsReferenced) {
    imports.push(`import { ${aggName} } from "${aggregateModule(aggName)}";`);
  }
  for (const aggName of reposReferenced) {
    imports.push(`import { ${aggName}Repository } from "${repositoryModule(aggName)}";`);
  }
  if (voEnumReferenced.length > 0) {
    imports.push(`import { ${voEnumReferenced.join(", ")} } from "${barrel("value-objects")}";`);
  }
  // Domain-service namespaces a workflow body calls (`Registration.…`,
  // `Pricing.…`) — imported from the generated `domain/services.ts`.  Filtered
  // to those actually referenced in the body text (a pure-service call already
  // rendered as `Service.op(…)` will match; a reading-service call renders
  // `(await Service.op(handle, …))` which also matches).
  const servicesReferenced = ctx.domainServices
    .map((s) => s.name)
    .filter((n) => new RegExp(`\\b${n}\\.\\w`).test(bodyStr));
  if (servicesReferenced.length > 0) {
    imports.push(
      `import { ${servicesReferenced.sort().join(", ")} } from "${barrel("services")}";`,
    );
  }
  // Resource-op verb helpers: `<resource>$<verb>` exported by
  // the client module at `../resources/<sourceType>`.  Group the
  // imports by sourceType module; one named import per (resource, verb)
  // pair the body uses.
  const helperByModule = new Map<string, Set<string>>();
  for (const wf of ctx.workflows) {
    for (const op of resourceCalls(workflowBodyStmts(wf)).resourceOps) {
      const sourceType = resourceSourceTypes.get(op.resourceName);
      if (!sourceType) continue;
      const mod = resourceModule(sourceType);
      const set = helperByModule.get(mod) ?? new Set<string>();
      set.add(`${op.resourceName}$${op.verb}`);
      helperByModule.set(mod, set);
    }
  }
  for (const [mod, helpers] of helperByModule) {
    imports.push(`import { ${[...helpers].sort().join(", ")} } from "${mod}";`);
  }
  // Typed in-system api helpers: `<resource>$<operationId>` from the single
  // generated client module.
  const apiHelpers = new Set<string>();
  for (const wf of ctx.workflows) {
    for (const op of resourceCalls(workflowBodyStmts(wf)).remoteApiOps) {
      apiHelpers.add(`${op.resourceName}$${op.operationId}`);
    }
  }
  // A create body that calls another deployable keys its calls
  // (`src/ir/plan/effect-key.ts`).
  if (
    ctx.workflows.some((wf) => apiCallSteps(createBodyStmts(wf)).length > 0) ||
    body.some((l) => l.includes("beginEffectKeys("))
  )
    apiHelpers.add("beginEffectKeys");
  if (apiHelpers.size > 0) {
    imports.push(
      `import { ${[...apiHelpers].sort().join(", ")} } from "${resourceModule("api-clients")}";`,
    );
  }
  return [...imports, "", ...body].join("\n") + "\n";
}

/** Emit the in-process subscription handlers + the `createInProcessDispatcher`
 *  factory for a context that has channel-routed subscriptions. */
function emitSubscriptionHandlers(
  ctx: EnrichedBoundedContextIR,
  tables: SystemTables,
  /** Source-map — forwarded into each reactor/starter handler
   *  body (see `emitHandlerFn` / `emitEventSourcedHandlerFn`). */
  opFragments?: OpFragment[],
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
  tenantMember?: string,
): string[] {
  const subs = ctx.eventSubscriptions;
  const out: string[] = [];
  // Group handler names by event type for the dispatcher switch.
  const byEvent = new Map<string, string[]>();
  // The delivery row each handler is the listener of, by handler name.
  const destinations = new Map<string, string>();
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
    out.push(
      ...(wf.eventSourced
        ? emitEventSourcedHandlerFn(
            fn,
            tables,
            wf,
            sub.trigger,
            sub.event,
            sub.param,
            correlation,
            statements,
            ctx,
            started,
            continues,
            opFragments,
            usingMikro,
            reactionBoundary(wf, receivesDurable).claimsInbox ? handlerKey : undefined,
            handlerKey,
            records,
            isolation,
            databaseOf(wf),
            sys,
            noticed.has(wf.name),
            tenantMember,
          )
        : emitHandlerFn(
            fn,
            tables,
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
            opFragments,
            usingMikro,
            records,
            isolation,
            databaseOf(wf),
            sys,
            noticed.has(wf.name),
            tenantMember,
          )),
    );
    out.push("");
    if (continues) continue;
    const list = byEvent.get(sub.event) ?? [];
    list.push(fn);
    byEvent.set(sub.event, list);
    const command = commandOf(sub);
    if (command !== undefined) commands.set(fn, command);
    const row = (delivery.get(sub.event) ?? []).find((r) => r.subscription === sub);
    if (row) destinations.set(fn, row.destination);
  }
  out.push(
    ...emitDispatcherFactory(
      byEvent,
      usingMikro,
      delivery.size > 0 ? destinations : undefined,
      // Every reactor the dispatcher runs inline runs as the system principal.
      // On drizzle a durable event reaches it only from the relay, which
      // already opened that frame; an event carried only by ephemeral
      // channels is dispatched inline and needs its own.
      carriesOrigin ? (event) => usingMikro || !durable.has(event) : () => false,
      commands,
      carriesOrigin && sys !== undefined ? orglessEventNames(sys) : new Set(),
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
): string {
  if (durable.size === 0) return "";
  const out: string[] = [
    "// Auto-generated.  Do not edit by hand.",
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    `import type * as Events from "${barrel("events")}";`,
    ...(usingMikro
      ? [
          // The relay claims its batch with LockMode (the shared claim policy).
          `import { LockMode } from "@mikro-orm/postgresql";`,
          `import { randomUUID } from "node:crypto";`,
          `import { ${MIKRO_OUTBOX_ROW_CLASS} } from "${barrel("entities")}";`,
        ]
      : [
          `import type { NodePgDatabase } from "drizzle-orm/node-postgres";`,
          `import { eq, lt, sql } from "drizzle-orm";`,
          `import { randomUUID } from "node:crypto";`,
          `import * as schema from "${barrel("schema")}";`,
        ]),
    ...(carriesOrigin
      ? [
          `import { currentEventOrigin, type EventOrigin, runAsEventOrigin } from "${authModule("middleware")}";`,
        ]
      : []),
    `import { baseLogger } from "${obsModule("log")}";`,
    "",
  ];
  out.push(...emitDispatcherFactory(new Map(), usingMikro));
  out.push("");
  out.push(...emitOutboxMachinery(tables, durable, usingMikro, carriesOrigin, delivery, [ctx]));
  const revived = [
    ...relayRevivedValueObjects(durable, [ctx]),
    ...relayRevivedEnums(durable, [ctx]).map((n) => `type ${n}`),
  ];
  if (revived.length > 0) {
    out.splice(
      out.indexOf(""),
      0,
      `import { ${revived.join(", ")} } from "${barrel("value-objects")}";`,
    );
  }
  return `${out.join("\n")}\n`;
}

function emitDispatcherFactory(
  byEvent: Map<string, string[]>,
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
    out.push(`  event: Events.DomainEvent,`);
    out.push(`  run: () => Promise<void>,`);
    out.push(`): Promise<void> {`);
    out.push(`  if (!opts.isolateReactorFailures) return run();`);
    out.push(`  try {`);
    out.push(`    await run();`);
    out.push(`  } catch (err) {`);
    out.push(
      `    const eventId = (event as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? randomUUID();`,
    );
    out.push(
      `    ${renderHonoStoreLogCall("reactorFailed", "handler, event_type: event.type, event_id: eventId, error: err instanceof Error ? err.message : String(err)")}`,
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
  out.push(`    async dispatch(event: Events.DomainEvent): Promise<void> {`);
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
      const call =
        command === undefined
          ? `${fn}(db, raised, event)`
          : `${ref(tsNamed(obsModule("command"), "runCommand"))}(${JSON.stringify(command)}, () => ${fn}(db, raised, event))`;
      const frame = orgless.has(event)
        ? `runAsEventOrigin(${ref(tsNamed(authModule("middleware"), "orglessOrigin"))}(currentEventOrigin()), () => ${call})`
        : systemFrame(event)
          ? `runAsEventOrigin(currentEventOrigin(), () => ${call})`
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

function collectUsedValueObjects(ctx: BoundedContextIR) {
  const pool = valueObjectPool(ctx);
  const { valueObjects } = collectReachableTypes(workflowSchemaSeeds(ctx), pool);
  // Dependency order — see `collectUsedValueObjects` in routes-builder.ts.
  return orderValueObjectsByDependency(pool.filter((v) => valueObjects.has(v.name)));
}

function collectUsedEnums(ctx: BoundedContextIR) {
  const { enums } = collectReachableTypes(workflowSchemaSeeds(ctx), valueObjectPool(ctx));
  return enumPool(ctx).filter((e) => enums.has(e.name));
}
