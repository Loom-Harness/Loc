// ---------------------------------------------------------------------------
// Workflow `send` and `step` (D-WORKFLOW-STEPS).
//
//   loom.workflow-send-placement   only a workflow body sends (a handler does
//                                  not, ruling 135).
//   loom.workflow-send-record      the sent name is a `command` / `query`
//                                  record of the named context; its fields are
//                                  the record's.
//   loom.workflow-send-handler     exactly one declaration catches the record;
//                                  `let r = send` needs a declared result.
//   loom.workflow-send-result-unmatched
//                                  a `T or E` result bound with `let` is matched.
//   loom.workflow-step-undo-required
//                                  a step that commits on its own and that
//                                  anything able to fail follows carries
//                                  `undo { … }` or `final`.
//   loom.workflow-step-duplicate
//                                  two `step` blocks of one workflow share a
//                                  name: the logs and a failure answer name a
//                                  step, so a name is unique in its workflow.
//   loom.workflow-step-cross-storage
//                                  a scope declared as one transaction (a step,
//                                  a `transactional` workflow) reaches one
//                                  storage, and every send in it is delivered
//                                  now.
//   loom.workflow-change-between-steps
//                                  in a body that keeps a run, state and
//                                  aggregates change only inside a step, or
//                                  before the first one (row 668).
//   loom.workflow-send-outbox-unsupported
//                                  a send to a context on another storage of
//                                  the same deployable is refused: one
//                                  deployable keeps one database.
//   loom.workflow-send-no-channel
//                                  a send to a context another deployable hosts
//                                  is a command row: a durable channel the
//                                  sender lists carries the record, and a
//                                  deployable hosting its context lists it.
//   loom.workflow-send-outbox-result
//                                  such a send returns nothing (row 351).
//   loom.workflow-send-outbox-unobserved
//                                  (warning) from a command `create` its outcome
//                                  is never observed (row 402).
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { handlersOf } from "../../plan/command-bus.js";
import { commandReceipts, commandRow } from "../../plan/command-delivery.js";
import { changesBetweenSteps } from "../../plan/workflow-run.js";
import {
  type SendIR,
  sendDelivery,
  sendsIn,
  stepStores,
  stepsNeedingCompensation,
  workflowSteps,
} from "../../plan/workflow-steps.js";
import type {
  BoundedContextIR,
  DeployableIR,
  EnrichedLoomModel,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import { commandWorkflowsOf } from "../../util/workflow-command-route.js";
import type { LoomDiagnostic } from "./diagnostic.js";

interface Body {
  readonly label: string;
  readonly statements: readonly WorkflowStmtIR[];
  /** True when the whole body is one transaction (a `transactional`
   *  workflow's command `create`). */
  readonly oneTransaction: boolean;
  /** True for a command `create`: it runs in the request and never waits for
   *  a command row's outcome (row 402). */
  readonly commandCreate: boolean;
}

function workflowBodies(wf: WorkflowIR): Body[] {
  return [
    ...wf.creates.map((c) => ({
      label: c.name ? `create ${c.name}` : "create",
      statements: c.statements,
      oneTransaction: c.triggerKind === "command" && wf.transactional,
      commandCreate: c.triggerKind === "command",
    })),
    ...wf.subscriptions.map((s) => ({
      label: `on(${s.event})`,
      statements: s.statements,
      oneTransaction: false,
      commandCreate: false,
    })),
  ];
}

export function validateWorkflowSends(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  const contexts = allContexts(loom);
  for (const c of contexts) ctxByName.set(c.name, c);
  const sysOf = new Map<string, SystemIR>();
  for (const sys of loom.systems)
    for (const sd of sys.subdomains) for (const c of sd.contexts) sysOf.set(c.name, sys);
  for (const ctx of allContexts(loom)) {
    const sys = sysOf.get(ctx.name);
    for (const h of [...ctx.commandHandlers, ...(ctx.queryHandlers ?? [])])
      refuseInHandler(`${ctx.name}/${h.name}`, h.name, h.statements, diags);
    for (const wf of ctx.workflows) {
      checkStepNames(wf, `${ctx.name}/${wf.name}`, diags);
      for (const body of workflowBodies(wf)) {
        const where = `${ctx.name}/${wf.name}`;
        const owner = `workflow '${wf.name}' ${body.label}`;
        for (const send of sendsIn(body.statements))
          checkSend(send, owner, where, ctxByName, body.statements, diags);
        for (const step of stepsNeedingCompensation(
          body.statements,
          body.oneTransaction,
          wf.stateFields.length > 0,
        ))
          diags.push({
            severity: "error",
            code: "loom.workflow-step-undo-required",
            message: diagMessage("loom.workflow-step-undo-required", { owner, step: step.name }),
            source: where,
            origin: step.origin ?? wf.origin,
          });
        if (sys) checkDelivery(body, ctx, sys, owner, where, diags);
      }
    }
    for (const wf of commandWorkflowsOf(ctx))
      for (const st of changesBetweenSteps(wf, ctx, contexts))
        diags.push({
          severity: "error",
          code: "loom.workflow-change-between-steps",
          message: diagMessage("loom.workflow-change-between-steps", { workflow: wf.name }),
          source: `${ctx.name}/${wf.name}`,
          origin: st.origin ?? wf.origin,
        });
  }
}

/** A `step` block's name is unique across every body of its workflow: the
 *  logs and a failure answer ("failed at step `pay`") name the step. */
function checkStepNames(wf: WorkflowIR, where: string, diags: LoomDiagnostic[]): void {
  const seen = new Set<string>();
  for (const body of workflowBodies(wf))
    for (const step of workflowSteps(body.statements, body.oneTransaction)) {
      if (step.kind !== "block") continue;
      if (seen.has(step.name))
        diags.push({
          severity: "error",
          code: "loom.workflow-step-duplicate",
          message: diagMessage("loom.workflow-step-duplicate", {
            workflow: wf.name,
            step: step.name,
          }),
          source: where,
          origin: step.stmt.origin ?? wf.origin,
        });
      seen.add(step.name);
    }
}

/** Only a workflow sends (ruling 135): a handler changes aggregates itself. */
function refuseInHandler(
  where: string,
  handler: string,
  statements: readonly WorkflowStmtIR[],
  diags: LoomDiagnostic[],
): void {
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind !== "send" && n.kind !== "step") return;
      diags.push({
        severity: "error",
        code: "loom.workflow-send-placement",
        message: diagMessage("loom.workflow-send-placement#handler", {
          handler,
          what: n.kind === "send" ? `send ${n.record}` : `step ${n.name}`,
        }),
        source: where,
        origin: n.origin,
      });
    });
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
  const record = target?.payloads.find(
    (p) => p.name === send.record && (p.kind === "command" || p.kind === "query"),
  );
  if (!target || !record) {
    diags.push({
      ...site,
      code: "loom.workflow-send-record",
      message: diagMessage("loom.workflow-send-record#unknown", {
        owner,
        record: record$,
        context: send.context,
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
  const result = send.result;
  if (!result) return;
  const only = handlers[0]!;
  const declaresResult = only.handler.form === "workflow-create" || only.returnType !== undefined;
  if (!declaresResult || result.type.kind === "none") {
    diags.push({
      ...site,
      code: "loom.workflow-send-handler",
      message: diagMessage("loom.workflow-send-handler#no-result", {
        owner,
        record: record$,
        name: result.name,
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
        name: result.name,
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
  const steps = workflowSteps(body.statements, body.oneTransaction).filter(
    (s) => s.kind === "block" && s.mode === "own-commit",
  );
  for (const d of sys.deployables) {
    if (!d.contextNames.includes(sender.name)) continue;
    const scopes: { name: string; sends: SendIR[]; ownState: boolean }[] = body.oneTransaction
      ? [{ name: body.label, sends: sendsIn(body.statements), ownState: true }]
      : steps.map((s) => ({ name: `step ${s.name}`, sends: [...s.sends], ownState: false }));
    const inScope = new Set(scopes.flatMap((s) => s.sends));
    for (const scope of scopes) {
      const stores = stepStores(scope.sends, sender, d, sys, scope.ownState);
      const outboxed = scope.sends.filter((s) => sendDelivery(s, sender, d, sys).kind === "outbox");
      if (stores.size <= 1 && outboxed.length === 0) continue;
      const reached = [...stores.entries()]
        .map(
          ([storage, reasons]) =>
            `'${storage}' (${reasons.map((r) => `${r.via}, resource ${r.resource}`).join("; ")})`,
        )
        .concat(
          outboxed.map(
            (s) => `${s.context}.${s.record} (not hosted by '${d.name}' on its storage)`,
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
        origin: (scope.sends[0] ?? steps[0]?.stmt)?.origin,
      });
    }
    for (const send of sendsIn(body.statements)) {
      if (inScope.has(send)) continue;
      const delivery = sendDelivery(send, sender, d, sys);
      if (delivery.kind !== "outbox") continue;
      if (delivery.reason === "other-deployable") {
        checkCommandRow(send, body, sender, d, sys, owner, where, diags);
        continue;
      }
      diags.push({
        severity: "error",
        code: "loom.workflow-send-outbox-unsupported",
        message: diagMessage("loom.workflow-send-outbox-unsupported", {
          owner,
          record: `${send.context}.${send.record}`,
          deployable: d.name,
          why: `'${send.context}' keeps its state on storage '${delivery.storage}', not '${delivery.senderStorage}'`,
        }),
        source: where,
        origin: send.origin,
      });
    }
  }
}

/** A send to a context another deployable hosts is a command row
 *  (`command-delivery.ts`): a durable binding the sender lists carries its
 *  record, and a deployable hosting the record's context lists the same
 *  channel source to receive it.  It returns nothing (row 351), and from a
 *  command `create` its outcome is never observed (row 402). */
function checkCommandRow(
  send: SendIR,
  body: Body,
  sender: BoundedContextIR,
  d: DeployableIR,
  sys: SystemIR,
  owner: string,
  where: string,
  diags: LoomDiagnostic[],
): void {
  const record = `${send.context}.${send.record}`;
  const row = commandRow(send, sender, d, sys);
  const received =
    row !== undefined &&
    sys.deployables.some(
      (r) =>
        r.contextNames.includes(send.context) &&
        commandReceipts(r, sys).some(
          (c) => c.record === send.record && c.binding.csName === row.binding.csName,
        ),
    );
  if (!received) {
    diags.push({
      severity: "error",
      code: "loom.workflow-send-no-channel",
      message: diagMessage("loom.workflow-send-no-channel", {
        owner,
        record,
        deployable: d.name,
        context: send.context,
        why:
          row === undefined
            ? `no channel '${d.name}' lists in \`channels:\` carries '${send.record}' with \`retention: log\` or \`work\``
            : `no deployable that hosts '${send.context}' lists channel source '${row.binding.csName}'`,
      }),
      source: where,
      origin: send.origin,
    });
    return;
  }
  if (send.result) {
    diags.push({
      severity: "error",
      code: "loom.workflow-send-outbox-result",
      message: diagMessage("loom.workflow-send-outbox-result", {
        owner,
        record,
        name: send.result.name,
        deployable: d.name,
      }),
      source: where,
      origin: send.origin,
    });
    return;
  }
  if (body.commandCreate)
    diags.push({
      severity: "warning",
      code: "loom.workflow-send-outbox-unobserved",
      message: diagMessage("loom.workflow-send-outbox-unobserved", { owner, record }),
      source: where,
      origin: send.origin,
    });
}
