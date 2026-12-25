// The bodies an event starts: state-based and event-sourced handlers.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { statementSubRegions } from "../../../../generator/_trace/sourcemap.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import type { OpFragment } from "../../../../generator/typescript/emit/aggregate.js";
import { obsModule } from "../../../../generator/typescript/layout.js";
import { STORE_WORK } from "../../../../generator/typescript/open-repository.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { crossOrgEmits } from "../../../../ir/plan/cross-org-emit.js";
import {
  DELIVERY_ENVELOPE,
  type ListenerOrderKey,
  workflowOrderKey,
} from "../../../../ir/plan/delivery.js";
import { apiCallSteps } from "../../../../ir/plan/effect-key.js";
import { bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import { byIdLoadScope, isStatelessWorkflow } from "../../../../ir/plan/index.js";
import { workflowInstanceRowScope } from "../../../../ir/plan/route-scope.js";
import type {
  BoundedContextIR,
  ExprIR,
  IsolationLevel,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import { workflowEmits } from "../../../../ir/util/walk.js";
import {
  bodyStores,
  closeTransaction,
  currentUserLine,
  onDatabaseLine,
  openTransaction,
  raiseCollected,
  WORK,
  withoutUnread,
} from "../body-frame.js";
import { messageKeyBase } from "../effect-key-builder.js";
import { type SentRecord, sendKeyLines } from "../workflow-send-builder.js";
import { openWorkflowRun, workflowStateType } from "../workflow-store-builder.js";
import {
  announceInstance,
  bodySends,
  collectReposFromStmts,
  homeOf,
  NO_CROSS_ORG,
  renderOrderKey,
  repoHandles,
  storeLog,
} from "./shared.js";
import { allocateLiteral } from "./state.js";
import { honoWorkflowStmtTarget, portKeyLines } from "./statements.js";

/** The exported handler of a reaction (`reactionBoundary`): it runs
 *  `<fn>Apply` in one transaction of the `work` it is given, so a failure part-way
 *  through the body — after a loop saved a row, say — rolls every effect back, and
 *  what the body raises goes out once the transaction has committed.  When the
 *  workflow claims in the consumer inbox and the event carries an id, the claim
 *  `(workflow:<name>, event_id)` runs first in the same transaction; a claim that
 *  inserts no row is a delivery already applied, here or on another replica. */
function emitReactionWrapper(
  fn: string,
  consumerKey: string | undefined,
  eventName: string,
  paramName: string,
  /** The level the reaction's transaction pins (`bodyIsolation`). */
  isolation?: IsolationLevel,
  /** The workflow's database, on a deployable with several: the inbox claim and
   *  the body run on it. */
  database?: string,
): string[] {
  const claimed =
    consumerKey === undefined
      ? []
      : [
          `    if (__eventId !== undefined && !(await ${WORK}.run((db) => ${T.claimDelivery}(db, ${JSON.stringify(consumerKey)}, __eventId)))) return;`,
        ];
  return [
    `export async function ${fn}(${database === undefined ? WORK : "__given"}: ${STORE_WORK}, ${paramName}: ${TT.Events}.${eventName}): Promise<void> {`,
    ...onDatabaseLine("__given", database, "  "),
    ...(consumerKey === undefined
      ? []
      : [
          `  const __eventId = (${paramName} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey};`,
        ]),
    openTransaction("  "),
    ...claimed,
    `    await ${fn}Apply(${WORK}, ${paramName});`,
    // The relay may have opened it: for this listener at its level, or for one whose
    // event this one reacts to.
    closeTransaction("  ", isolation && { unlessOpen: isolation }),
    `}`,
    ``,
  ];
}

/** What an event-started `create` does when its key already has an instance. */
export interface StartedInstance {
  /** The workflow also reacts to the event (`starterSharesEvent`): the start's
   *  own body leaves an existing instance alone. */
  guarded: boolean;
  /** The reactors that continue it (`continuations`), each with the command it
   *  runs in. */
  reactors: readonly { fn: string; command: string | undefined }[];
}

/** The start's early exit when `exists`: the reactors that continue the
 *  instance run in the start's transaction, or, when every reactor reads
 *  another key, the event is not this instance's. */
function continueInstance(
  exists: string,
  started: StartedInstance,
  wf: WorkflowIR,
  eventName: string,
  paramName: string,
): string[] {
  const runs = started.reactors.map(({ fn, command }) => {
    const call = `${fn}Apply(${WORK}, ${paramName})`;
    return command === undefined
      ? `    await ${call};`
      : `    await ${ref(tsNamed(obsModule("command"), "runCommand"))}(${JSON.stringify(command)}, () => ${call});`;
  });
  return [
    `  if (${exists}) {`,
    ...(runs.length > 0
      ? runs
      : [
          `    ${storeLog("eventUnrouted", `workflow: "${wf.name}", event_type: "${eventName}", key: __key`)}`,
        ]),
    `    return;`,
    `  }`,
  ];
}

/** The body of a reaction, as the function its transaction and its starter run. */
function applyFunction(
  fn: string,
  paramName: string,
  eventName: string,
  body: readonly string[],
): string[] {
  const lines = [...currentUserLine(body, "  "), ...withoutUnread(body)];
  const work = new RegExp(`\\b${WORK}\\b`).test(lines.join("\n")) ? WORK : "_work";
  return [
    `async function ${fn}Apply(${work}: ${STORE_WORK}, ${paramName}: ${TT.Events}.${eventName}): Promise<void> {`,
    ...lines,
    `}`,
  ];
}

/** One reactor / event-create handler.  The inbound event instance binds as
 *  the body's event param directly (it is already domain-typed in-process —
 *  no wire→domain conversion, unlike the HTTP command path); what the
 *  body emits goes to its own subscribers after the commit (choreography chains).
 *
 *  Both forms are **persisted** when the workflow has a correlation field: a
 *  `create` starter loads-or-allocates its row (allocate seeds the correlation
 *  key + typed defaults for required saga state); an `on` reactor routes to the
 *  existing row, or — when none exists for the key — drops the event and logs
 *  `event_unrouted` (a continuation can't run before its start; channels.md
 *  drop+log policy).  Either way the body renders with `this.<stateField>`
 *  reading the row, and the row is saved at exit. */
export function emitHandlerFn(
  fn: string,
  wf: WorkflowIR,
  trigger: "on" | "create",
  eventName: string,
  paramName: string,
  correlation: ExprIR | undefined,
  statements: WorkflowStmtIR[],
  ctx: BoundedContextIR,
  started: StartedInstance,
  /** The body is one its workflow's starter runs: `<fn>Apply` alone. */
  continues: boolean,
  /** The handler's consumer-inbox key (`workflowConsumerKey`) when it claims
   *  durably delivered events; absent, it claims nothing. */
  consumerKey: string | undefined,
  /** The handler's name (`workflowConsumerKey`), which its effect keys are told
   *  apart by whether it claims or not. */
  handlerKey: string,
  /** Source-map — see `emitWorkflowRoute`'s `opFragments`; same
   *  fragment-only discipline, keyed off the SAME `${ctx.name}.${wf.name}`
   *  construct as the workflow's command-route body (a reactor/starter body
   *  belongs to the same workflow). */
  opFragments?: OpFragment[],
  /** `persistence: mikroorm` — the `db` handle is the EntityManager. */
  usingMikro = false,
  records: ReadonlyMap<string, SentRecord> = new Map(),
  /** The level the reaction's transaction pins (`bodyIsolation`). */
  isolation?: IsolationLevel,
  /** The workflow's database, on a deployable with several. */
  database?: string,
  /** The system's tenancy, which decides the body's cross-tenant emits. */
  tenancy?: Pick<SystemIR, "tenancy" | "subdomains">,
  /** A ui listens to this workflow's completion notice. */
  announced = false,
): string[] {
  // The body's emits that raise their event across tenants (`crossOrgEmits`).
  const bodyCrossOrg = tenancy ? crossOrgEmits(tenancy, statements) : NO_CROSS_ORG;
  const out: string[] = [];
  // A durably delivered event is claimed in the consumer inbox in the same
  // transaction as the body's effects (`src/ir/plan/consumer-inbox.ts`): the
  // exported handler opens the transaction and claims, `<fn>Apply` runs the
  // body.  A frame with no event id applies directly.
  const sendsOfBody = bodySends(statements, records, database);
  if (!continues)
    out.push(...emitReactionWrapper(fn, consumerKey, eventName, paramName, isolation, database));
  const wrapper = out.splice(0);
  out.push(...portKeyLines(statements, paramName, handlerKey));
  // The reaction's calls to other deployables, and its sends to another
  // database, are keyed under the id of the message that started it, so a
  // redelivery repeats the same keys (`EFFECT_KEY_BASES`).
  if (apiCallSteps(statements).length > 0)
    out.push(`  ${T.beginEffectKeys}(${messageKeyBase(paramName, handlerKey)});`);
  if (sendsOfBody)
    out.push(...sendKeyLines(statements, sendsOfBody, messageKeyBase(paramName, handlerKey), "  "));
  const persisted = !isStatelessWorkflow(wf);
  const hasEmit = workflowEmits(statements).length > 0;
  if (hasEmit) out.push(`  const workflowEvents: ${TT.Events}.DomainEvent[] = [];`);
  const noParams = new Map<string, string>();
  let thisName = "this";
  if (persisted) {
    out.push(
      `  const __key = ${renderOrderKey(workflowOrderKey(wf, correlation, paramName) as ListenerOrderKey, noParams)};`,
      `  const __run = ${openWorkflowRun(wf)};`,
    );
    const scoped = workflowInstanceRowScope(wf) !== undefined;
    // A row stored before instances carried a tenant is never resumed
    // (`INSTANCE_UNKNOWN_TENANT`); the event that would have continued it says
    // so.
    const unresumed = storeLog(
      "instanceUnresumed",
      `workflow: "${wf.name}", event_type: "${eventName}", key: __key`,
    );
    const legacy = "await __run.predatesTenants(__key)";
    const fresh = allocateLiteral(wf, ctx, { usingMikro });
    const stateType = workflowStateType(wf);
    if (trigger === "create") {
      // Load-or-allocate: a starter creates the instance if its key is new.
      if (started.guarded) {
        out.push(`  const __found = await __run.load(__key);`);
        out.push(...continueInstance("__found", started, wf, eventName, paramName));
        if (scoped) out.push(`  if (${legacy}) {`, `    ${unresumed}`, `  }`);
        out.push(`  const state: ${stateType} = ${fresh};`);
      } else if (scoped) {
        out.push(`  const __found = await __run.load(__key);`);
        out.push(`  if (!__found && (${legacy})) {`);
        out.push(`    ${unresumed}`);
        out.push(`  }`);
        out.push(`  const state: ${stateType} = __found ?? ${fresh};`);
      } else {
        out.push(`  const state: ${stateType} = (await __run.load(__key)) ?? ${fresh};`);
      }
    } else {
      // Route-to-existing, else drop + log: a continuation needs a started
      // instance.  `requestLog()` resolves the request-bound logger (the
      // dispatcher runs inside the request that emitted the event).
      out.push(`  const state = await __run.load(__key);`);
      out.push(`  if (!state) {`);
      if (scoped) out.push(`    if (${legacy}) {`, `      ${unresumed}`, `    }`);
      out.push(
        `    ${storeLog("eventUnrouted", `workflow: "${wf.name}", event_type: "${eventName}", key: __key`)}`,
      );
      out.push(`    return;`);
      out.push(`  }`);
    }
    thisName = "state";
  }
  const reactorRepos = collectReposFromStmts(statements, ctx);
  const handleOf = repoHandles([statements], [{ name: paramName }]);
  const stores = bodyStores(handleOf);
  out.push(...stores.open(reactorRepos, "  "));
  const stmtChunks = renderWorkflowStmtChunks(
    statements,
    honoWorkflowStmtTarget(
      ctx,
      bodyGatePlan(statements, ctx, "in-process"),
      noParams,
      byIdLoadScope({ statements, savesAtExit: [] }, ctx),
      stores,
      thisName,
      undefined,
      sendsOfBody,
      bodyCrossOrg,
      handleOf,
      undefined,
      undefined,
      homeOf(wf, ctx, tenancy),
    ),
    "  ",
  );
  out.push(...stmtChunks.flat());
  if (opFragments) {
    const chunkTexts = stmtChunks.map((ls) => ls.join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(statements, chunkTexts, `${ctx.name}.${wf.name}`),
      });
    }
  }
  if (persisted) out.push(`  await __run.save(state);`);
  if (persisted && announced) out.push(announceInstance(wf, "__key", "  "));
  // Raised last, in the reaction's transaction: a durable one commits with its writes.
  if (hasEmit) out.push(raiseCollected("  "));
  return [...wrapper, ...applyFunction(fn, paramName, eventName, out)];
}

/** One reactor / event-create handler for an **event-sourced** workflow
 *  (workflow-and-applier.md A2-S5b).  The saga analogue of an event-sourced
 *  aggregate's command: instead of loading-or-allocating a mutable state row,
 *  it folds the workflow's `<wf>_events` stream into `state` (the appliers),
 *  runs the emit-only body (which reads `state` and orchestrates other
 *  aggregates), then **appends its own emitted events** (those it folds) to the
 *  stream gap-free and re-publishes every emit for choreography.
 *
 *  Mirrors `emitHandlerFn` exactly except the persistence seam: fold-on-load in
 *  place of `loadX`, append-own-events in place of `saveX`.  A `create` starter
 *  folds a possibly-empty stream (initial state); an `on` reactor requires a
 *  non-empty stream (the saga must have started) and otherwise drops + logs
 *  `event_unrouted`.  Own-state is never written via `:=` (the A1 discipline
 *  forbids it — state changes only through folded events). */
export function emitEventSourcedHandlerFn(
  fn: string,
  wf: WorkflowIR,
  trigger: "on" | "create",
  eventName: string,
  paramName: string,
  correlation: ExprIR | undefined,
  statements: WorkflowStmtIR[],
  ctx: BoundedContextIR,
  started: StartedInstance,
  /** The body is one its workflow's starter runs: `<fn>Apply` alone. */
  continues: boolean,
  /** Source-map — see `emitWorkflowRoute`'s `opFragments`; same
   *  fragment-only discipline and construct id. */
  opFragments: OpFragment[] | undefined,
  /** The handler's consumer-inbox key when it claims durably delivered
   *  events: the claim and the stream append commit together. */
  consumerKey: string | undefined,
  /** The handler's name, which its effect keys are told apart by. */
  handlerKey: string,
  records: ReadonlyMap<string, SentRecord> = new Map(),
  /** The level the reaction's transaction pins (`bodyIsolation`). */
  isolation?: IsolationLevel,
  /** The workflow's database, on a deployable with several. */
  database?: string,
  /** The system's tenancy, which decides the body's cross-tenant emits. */
  tenancy?: Pick<SystemIR, "tenancy" | "subdomains">,
  /** A ui listens to this workflow's completion notice. */
  announced = false,
): string[] {
  // The body's emits that raise their event across tenants (`crossOrgEmits`).
  const bodyCrossOrg = tenancy ? crossOrgEmits(tenancy, statements) : NO_CROSS_ORG;
  const out: string[] = [];
  const sendsOfBody = bodySends(statements, records, database);
  if (!continues)
    out.push(...emitReactionWrapper(fn, consumerKey, eventName, paramName, isolation, database));
  const wrapper = out.splice(0);
  out.push(...portKeyLines(statements, paramName, handlerKey));
  // The reaction's calls to other deployables, and its sends to another
  // database, are keyed under the id of the message that started it, so a
  // redelivery repeats the same keys (`EFFECT_KEY_BASES`).
  if (apiCallSteps(statements).length > 0)
    out.push(`  ${T.beginEffectKeys}(${messageKeyBase(paramName, handlerKey)});`);
  if (sendsOfBody)
    out.push(...sendKeyLines(statements, sendsOfBody, messageKeyBase(paramName, handlerKey), "  "));
  out.push(`  const workflowEvents: ${TT.Events}.DomainEvent[] = [];`);
  const noParams = new Map<string, string>();
  out.push(
    `  const __key = ${renderOrderKey(workflowOrderKey(wf, correlation, paramName) as ListenerOrderKey, noParams)};`,
  );
  out.push(
    `  const __run = ${openWorkflowRun(wf)};`,
    `  const __stored = await __run.load(__key as string);`,
    `  const state = __stored.state;`,
  );
  if (workflowInstanceRowScope(wf)) {
    out.push(`  if (!__stored.started && (await __run.predatesTenants(__key as string))) {`);
    out.push(
      `    ${storeLog("instanceUnresumed", `workflow: "${wf.name}", event_type: "${eventName}", key: __key`)}`,
    );
    out.push(`  }`);
  }
  if (trigger === "on") {
    // A continuation needs a started saga — an empty stream means none exists.
    out.push(`  if (!__stored.started) {`);
    out.push(
      `    ${storeLog("eventUnrouted", `workflow: "${wf.name}", event_type: "${eventName}", key: __key`)}`,
    );
    out.push(`    return;`);
    out.push(`  }`);
  } else if (started.guarded) {
    out.push(...continueInstance("__stored.started", started, wf, eventName, paramName));
  }
  // `state` is read by the body's `this.<field>` refs (thisName: "state"); a
  // pure-emit body that never reads it would leave it unused — `void` keeps the
  // generated-code lint clean either way (same pattern as the apply param).
  out.push(`  void state;`);
  const reactorRepos = collectReposFromStmts(statements, ctx);
  const handleOf = repoHandles([statements], [{ name: paramName }]);
  const stores = bodyStores(handleOf);
  out.push(...stores.open(reactorRepos, "  "));
  const stmtChunks = renderWorkflowStmtChunks(
    statements,
    honoWorkflowStmtTarget(
      ctx,
      bodyGatePlan(statements, ctx, "in-process"),
      noParams,
      byIdLoadScope({ statements, savesAtExit: [] }, ctx),
      stores,
      "state",
      undefined,
      sendsOfBody,
      bodyCrossOrg,
      handleOf,
      undefined,
      undefined,
      homeOf(wf, ctx, tenancy),
    ),
    "  ",
  );
  out.push(...stmtChunks.flat());
  if (opFragments) {
    const chunkTexts = stmtChunks.map((ls) => ls.join("\n"));
    if (chunkTexts.length > 0) {
      opFragments.push({
        fragmentText: chunkTexts.join("\n"),
        subRegions: statementSubRegions(statements, chunkTexts, `${ctx.name}.${wf.name}`),
      });
    }
  }
  // Append the workflow's OWN events (the ones it folds) to its stream,
  // gap-free; every emitted event (own + choreography) is then re-published.
  out.push(`  await __run.append(__key as string, workflowEvents);`);
  if (announced) out.push(announceInstance(wf, "__key", "  "));
  // Raised last, in the reaction's transaction: a durable one commits with its writes.
  out.push(raiseCollected("  "));
  return [...wrapper, ...applyFunction(fn, paramName, eventName, out)];
}
