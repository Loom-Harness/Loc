// ---------------------------------------------------------------------------
// Workflow `send` (D-WORKFLOW-STEPS).
//
//   loom.workflow-send-placement   a command is sent from a workflow only; a
//                                  handler sends queries (ruling 204).
//   loom.query-send-cycle          query sends between contexts, or between a
//                                  context's handlers, form no cycle.
//   loom.workflow-send-record      the sent name is a `command` / `query`
//                                  record of the named context; its fields are
//                                  the record's.
//   loom.workflow-send-handler     exactly one declaration catches the record;
//                                  `let r = send` needs a declared result.
//   loom.workflow-send-result-unmatched
//                                  a `T or E` result bound with `let` is matched.
//   loom.workflow-step-cross-storage
//                                  a `transactional` workflow's body is one
//                                  transaction: it reaches one storage, and
//                                  every send in it is delivered now.
//   loom.workflow-send-isolation   a handler that names its own isolation level
//                                  is sent into a transaction at another one.
//   loom.workflow-send-outbox-unsupported
//                                  a send delivered through the command outbox
//                                  (another deployable or storage) is refused
//                                  until the outbox exists.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { nearestName } from "../../../util/edit-distance.js";
import { upperFirst } from "../../../util/naming.js";
import { dispatchedRecord, handlersOf, sentRecord } from "../../plan/command-bus.js";
import { isQuerySend, querySendCycles } from "../../plan/context-reads.js";
import { type SendIR, sendDelivery, sendStores, sendsIn } from "../../plan/workflow-sends.js";
import { startAnswer, workflowStartFor, workflowStartOf } from "../../plan/workflow-start.js";
import { bodyIsolation } from "../../plan/workflow-transaction.js";
import { pagedReturn } from "../../stdlib/generics.js";
import type {
  BoundedContextIR,
  EnrichedLoomModel,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { declaredOperationCommandFor } from "../../util/declared-request.js";
import { contextView } from "../../util/tenancy-view.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import { writtenName } from "../../util/written-name.js";
import type { LoomDiagnostic } from "./diagnostic.js";

interface Body {
  readonly label: string;
  readonly statements: readonly WorkflowStmtIR[];
  /** True when the whole body is one transaction (a `transactional`
   *  workflow's command `create`). */
  readonly oneTransaction: boolean;
  /** An `on` entry: a reaction, as against a `create`. */
  readonly reaction: boolean;
}

function workflowBodies(wf: WorkflowIR): Body[] {
  return [
    ...wf.creates.map((c) => ({
      label: c.name ? `create ${c.name}` : "create",
      statements: c.statements,
      oneTransaction: c.triggerKind === "command" && wf.transactional,
      reaction: false,
    })),
    ...wf.subscriptions.map((s) => ({
      label: `on(${s.event})`,
      statements: s.statements,
      oneTransaction: false,
      reaction: true,
    })),
  ];
}

export function validateWorkflowSends(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const c of allContexts(loom)) ctxByName.set(c.name, c);
  const sysOf = new Map<string, SystemIR>();
  for (const sys of loom.systems)
    for (const sd of sys.subdomains)
      for (const c of sd.contexts) sysOf.set(c.name, contextView(sys, c.name));
  const contexts = allContexts(loom);
  for (const ctx of contexts) {
    const sys = sysOf.get(ctx.name);
    eachContextBody(ctx, {}, (b) => {
      if (b.form !== "workflow") return;
      if (b.kind !== "command-handler" && b.kind !== "query-handler") return;
      const where = `${ctx.name}/${b.decl.name}`;
      const owner = `handler '${b.decl.name}'`;
      refuseCommandInHandler(where, b.decl.name, b.stmts, contexts, diags);
      const sends = sendsIn(b.stmts).filter((s) => isQuerySend(s, contexts));
      for (const send of sends) checkSend(send, owner, where, ctxByName, b.stmts, diags);
      if (sys) checkHandlerDelivery(sends, ctx, sys, owner, where, diags);
    });
    for (const wf of ctx.workflows) {
      for (const body of workflowBodies(wf)) {
        const where = `${ctx.name}/${wf.name}`;
        const owner = `workflow '${wf.name}' ${body.label}`;
        for (const send of sendsIn(body.statements)) {
          checkSend(send, owner, where, ctxByName, body.statements, diags);
          if (body.reaction) refuseStartInReaction(send, owner, where, ctxByName, diags);
        }
        if (sys) {
          checkDelivery(body, ctx, sys, owner, where, diags);
          checkIsolation(wf, body, ctx, sys, owner, where, ctxByName, diags);
        }
      }
    }
  }
  for (const cycle of querySendCycles(contexts))
    diags.push({
      severity: "error",
      code: "loom.query-send-cycle",
      message:
        cycle.kind === "context"
          ? diagMessage("loom.query-send-cycle#context", { path: cycle.path.join(" → ") })
          : diagMessage("loom.query-send-cycle#handler", { path: cycle.path.join(" → ") }),
      source: cycle.from,
      origin: cycle.origin,
    });
}

/** A sent handler runs in the block's open transaction, whose level cannot
 *  change any more: a handler that names another one would silently run without
 *  it, and one whose data source gives it one does (a warning: the model may count
 *  on it only where the handler commits alone).  A send to another database commits alone, at the handler's own level. */
function checkIsolation(
  wf: WorkflowIR,
  body: Body,
  sender: BoundedContextIR,
  sys: SystemIR,
  owner: string,
  where: string,
  ctxByName: ReadonlyMap<string, BoundedContextIR>,
  diags: LoomDiagnostic[],
): void {
  const joined = bodyIsolation({ kind: "workflow", wf }, sender, sys).level;
  for (const send of sendsIn(body.statements)) {
    const target = ctxByName.get(send.context);
    const handler = target?.commandHandlers.find(
      (h) => dispatchedRecord(target, h.name)?.record === send.record,
    );
    if (!handler) continue;
    const level = bodyIsolation({ kind: "command-handler", handler }, target, sys).level;
    if (level === undefined || level === joined) continue;
    const joins = sys.deployables.some(
      (d) =>
        d.contextNames.includes(sender.name) && sendDelivery(send, sender, d, sys).kind === "now",
    );
    if (!joins) continue;
    // A level the handler does not name is its data source's, for when it commits alone.
    const named = handler.isolation !== undefined;
    diags.push({
      severity: named ? "error" : "warning",
      code: "loom.workflow-send-isolation",
      message: named
        ? diagMessage("loom.workflow-send-isolation", {
            owner,
            record: send.record,
            handler: handler.name,
            level,
            joined: joined ? `'${joined}'` : "the connection's default level",
          })
        : diagMessage("loom.workflow-send-isolation#data-source", {
            owner,
            record: send.record,
            handler: handler.name,
            level,
            joined: joined ? `'${joined}'` : "the connection's default level",
          }),
      source: where,
      origin: send.origin,
    });
  }
}

/** A reaction starts a workflow by event only (rulings 117, 416): `emit` the
 *  event and let the workflow's `create(e: …) by …` react to it. */
function refuseStartInReaction(
  send: SendIR,
  owner: string,
  where: string,
  ctxByName: ReadonlyMap<string, BoundedContextIR>,
  diags: LoomDiagnostic[],
): void {
  const target = ctxByName.get(send.context);
  const start = target && workflowStartFor(target, send.record);
  if (!start) return;
  diags.push({
    severity: "error",
    code: "loom.workflow-send-placement",
    message: diagMessage("loom.workflow-send-placement#reaction", {
      owner,
      record: send.record,
      workflow: start.workflow.name,
    }),
    source: where,
    origin: send.origin,
  });
}

/** Only a workflow sends a command (ruling 135): a handler changes aggregates
 *  itself, and reads another context by sending it a query. */
function refuseCommandInHandler(
  where: string,
  handler: string,
  statements: readonly WorkflowStmtIR[],
  contexts: readonly BoundedContextIR[],
  diags: LoomDiagnostic[],
): void {
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind !== "send" || isQuerySend(n, contexts)) return;
      diags.push({
        severity: "error",
        code: "loom.workflow-send-placement",
        message: diagMessage("loom.workflow-send-placement#handler", {
          handler,
          what: `send ${n.record}`,
        }),
        source: where,
        origin: n.origin,
      });
    });
}

/** The record a `send` of an undeclared name most likely means: the one that
 *  carries the operation the name spells (`TakeOutSlot` for `takeOut`, whose
 *  record is `TakeOut`), else the nearest name. */
function sentRecordMeant(ctx: BoundedContextIR, name: string): string | undefined {
  for (const agg of ctx.aggregates)
    for (const op of agg.operations) {
      const short = upperFirst(op.name);
      if (name !== short && name !== `${short}${agg.name}`) continue;
      const record = declaredOperationCommandFor(ctx.payloads, agg, op.name);
      if (record) return record.name;
    }
  return nearestName(
    name,
    ctx.payloads.filter((p) => p.kind === "command" || p.kind === "query").map((p) => p.name),
  );
}

function checkSend(
  send: SendIR,
  owner: string,
  where: string,
  ctxByName: ReadonlyMap<string, BoundedContextIR>,
  body: readonly WorkflowStmtIR[],
  diags: LoomDiagnostic[],
): void {
  const site = { severity: "error" as const, source: where, origin: send.origin };
  const record$ = send.record;
  const target = ctxByName.get(send.context);
  // A declared record, else a positional create's implicit `Start<W>`.
  const record = target && sentRecord(target, send.record);
  if (!target || !record) {
    diags.push({
      ...site,
      code: "loom.workflow-send-record",
      message: diagMessage("loom.workflow-send-record#unknown", {
        owner,
        record: record$,
        context: send.context,
        suggestion: target && sentRecordMeant(target, record$),
      }),
    });
    return;
  }
  const given = new Set(send.fields.map((f) => f.name));
  for (const f of send.fields)
    if (!record.fields.some((rf) => rf.name === f.name))
      diags.push({
        ...site,
        code: "loom.workflow-send-record",
        message: diagMessage("loom.workflow-send-record#unknown-field", {
          owner,
          record: record$,
          field: f.name,
        }),
      });
  for (const rf of record.fields)
    if (
      !rf.optional &&
      rf.default === undefined &&
      rf.type.kind !== "optional" &&
      !given.has(rf.name)
    )
      diags.push({
        ...site,
        code: "loom.workflow-send-record",
        message: diagMessage("loom.workflow-send-record#missing-field", {
          owner,
          record: record$,
          field: rf.name,
        }),
      });
  const handlers = handlersOf(target, send.record);
  if (handlers.length === 0) {
    diags.push({
      ...site,
      code: "loom.workflow-send-handler",
      message: diagMessage("loom.workflow-send-handler#none", {
        owner,
        record: record$,
        kind: record.kind,
        context: target.name,
      }),
    });
    return;
  }
  if (handlers.length > 1) {
    diags.push({
      ...site,
      code: "loom.workflow-send-handler",
      message: diagMessage("loom.workflow-send-handler#several", {
        owner,
        record: record$,
        handlers: handlers.map((h) => `'${h.handler.name}'`).join(", "),
      }),
    });
    return;
  }
  const only = handlers[0]!;
  // Ruling 583: a paged query answers a page to a caller that asks for the
  // next one; a workflow never pages, so the record is never sendable.
  if (only.returnType && pagedReturn(only.returnType)) {
    diags.push({
      ...site,
      code: "loom.workflow-send-handler",
      message: diagMessage("loom.workflow-send-handler#paged", {
        owner,
        record: record$,
        handler: only.handler.name,
      }),
    });
    return;
  }
  const result = send.result;
  if (!result) return;
  // A record a workflow `create` catches starts that workflow (ruling 416),
  // which answers the create's result, else the started instance's id.
  const start = workflowStartOf(target, only);
  const declaresResult = start ? startAnswer(start).kind !== "none" : only.returnType !== undefined;
  if (start && !declaresResult) {
    diags.push({
      ...site,
      code: "loom.workflow-send-handler",
      message: diagMessage("loom.workflow-send-handler#start-no-result", {
        owner,
        record: record$,
        name: writtenName(result),
        workflow: start.workflow.name,
      }),
    });
    return;
  }
  if (!declaresResult || result.type.kind === "none") {
    diags.push({
      ...site,
      code: "loom.workflow-send-handler",
      message: diagMessage("loom.workflow-send-handler#no-result", {
        owner,
        record: record$,
        name: writtenName(result),
        handler: only.handler.name,
      }),
    });
    return;
  }
  if (result.errorVariants.length > 0 && !matchedIn(body, result.name))
    diags.push({
      ...site,
      code: "loom.workflow-send-result-unmatched",
      message: diagMessage("loom.workflow-send-result-unmatched", {
        owner,
        record: record$,
        name: writtenName(result),
        errors: result.errorVariants.map((v) => `'${v}'`).join(", "),
      }),
    });
}

/** True when a statement `match` over `name` covers every variant. */
function matchedIn(body: readonly WorkflowStmtIR[], name: string): boolean {
  let found = false;
  for (const st of body)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "variant-match" && n.subject.kind === "ref" && n.subject.name === name)
        found = true;
    });
  return found;
}

function checkDelivery(
  body: Body,
  sender: BoundedContextIR,
  sys: SystemIR,
  owner: string,
  where: string,
  diags: LoomDiagnostic[],
): void {
  for (const d of sys.deployables) {
    if (!d.contextNames.includes(sender.name)) continue;
    const scopes: { name: string; sends: SendIR[]; ownState: boolean }[] = body.oneTransaction
      ? [{ name: body.label, sends: sendsIn(body.statements), ownState: true }]
      : [];
    const inScope = new Set(scopes.flatMap((s) => s.sends));
    for (const scope of scopes) {
      const stores = sendStores(scope.sends, sender, d, sys, scope.ownState);
      // A send to another deployable, or to another database of this one,
      // commits on its own and cannot join the scope's one transaction.
      const apart = scope.sends.filter((s) => sendDelivery(s, sender, d, sys).kind !== "now");
      if (stores.size <= 1 && apart.length === 0) continue;
      const reached = [...stores.entries()]
        .map(
          ([storage, reasons]) =>
            `'${storage}' (${reasons.map((r) => `${r.via}, resource ${r.resource}`).join("; ")})`,
        )
        .concat(
          apart.map((s) =>
            sendDelivery(s, sender, d, sys).kind === "outbox"
              ? `${s.context}.${s.record} (not hosted by '${d.name}')`
              : `${s.context}.${s.record} (another database of '${d.name}', which commits by itself)`,
          ),
        );
      diags.push({
        severity: "error",
        code: "loom.workflow-step-cross-storage",
        message: diagMessage("loom.workflow-step-cross-storage", {
          owner,
          scope: scope.name,
          deployable: d.name,
          reached: reached.join(", "),
        }),
        source: where,
        origin: scope.sends[0]?.origin,
      });
    }
    for (const send of sendsIn(body.statements)) {
      if (inScope.has(send)) continue;
      const delivery = sendDelivery(send, sender, d, sys);
      if (delivery.kind === "own-database" && d.persistence === "mikroorm") {
        // The effect-keyed send renders on drizzle only.
        diags.push({
          severity: "error",
          code: "loom.datasource-several-databases-unsupported",
          message: diagMessage("loom.datasource-several-databases-unsupported", {
            owner,
            record: `${send.context}.${send.record}`,
            database: delivery.database,
            deployable: d.name,
          }),
          source: where,
          origin: send.origin,
        });
        continue;
      }
      if (delivery.kind === "own-database") {
        // Legal: it runs as its own transaction on the target's database, and
        // its effect key makes a re-run return the stored result.
        diags.push({
          severity: "warning",
          code: "loom.effect-in-transaction",
          message: diagMessage("loom.effect-in-transaction#send-other-database", {
            owner,
            record: `${send.context}.${send.record}`,
            database: delivery.database,
          }),
          source: where,
          origin: send.origin,
        });
        continue;
      }
      if (delivery.kind !== "outbox") continue;
      // Between deployables a workflow asks through the api and tells through
      // events (ruling 783): a send to another deployable is never built.
      diags.push({
        severity: "error",
        code: "loom.workflow-send-outbox-unsupported",
        message: diagMessage("loom.workflow-send-outbox-unsupported", {
          owner,
          record: `${send.context}.${send.record}`,
          deployable: d.name,
          context: send.context,
        }),
        source: where,
        origin: send.origin,
      });
    }
  }
}

/** A handler's query send is answered now: the deployable hosts the record's
 *  context. */
function checkHandlerDelivery(
  sends: readonly SendIR[],
  sender: BoundedContextIR,
  sys: SystemIR,
  owner: string,
  where: string,
  diags: LoomDiagnostic[],
): void {
  for (const d of sys.deployables) {
    if (!d.contextNames.includes(sender.name)) continue;
    for (const send of sends) {
      if (sendDelivery(send, sender, d, sys).kind !== "outbox") continue;
      diags.push({
        severity: "error",
        code: "loom.workflow-send-outbox-unsupported",
        message: diagMessage("loom.workflow-send-outbox-unsupported#query", {
          owner,
          record: `${send.context}.${send.record}`,
          deployable: d.name,
          context: send.context,
        }),
        source: where,
        origin: send.origin,
      });
    }
  }
}
