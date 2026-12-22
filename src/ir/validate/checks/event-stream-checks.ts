// ---------------------------------------------------------------------------
// Where a repository event-stream read may stand (`src/util/event-stream.ts`).
//
// `let e = Accounts.events(id)` binds one page of an event-sourced row's stored
// events.  The page window (`page` / `pageSize`) is the route's, so the read
// stands only as the whole body of a paged queryHandler — its `requires` gates
// and the read, returned — which every live backend renders through its paged
// route.  Anywhere else no backend has a form for it.
//
//   loom.event-stream-read-placement  — the read stands outside that shape.
//   loom.event-stream-not-event-sourced — the aggregate keeps no event stream.
//
// An event field's default is what a stored payload lacking the field reads
// (`src/ir/plan/stored-events.ts`):
//
//   loom.event-default-unstored       — no log holds the event, so no read
//                                       would ever use it.
//   loom.event-default-not-constant   — it would read differently per replay.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { isConstantDefault, storedEventNames } from "../../plan/stored-events.js";
import { pagedReturn } from "../../stdlib/generics.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { forEachContextExpr } from "../../util/model-exprs.js";
import { eventStreamBodyIsPure, eventStreamReadStmt } from "../../util/paged-run.js";
import { walkExprDeep, walkStmtsDeep, walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type Read = Extract<WorkflowStmtIR, { kind: "event-stream-let" }>;

export function validateEventStreamReads(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const misplaced = (where: string, origin: LoomDiagnostic["origin"]) =>
    diags.push({
      severity: "error",
      code: "loom.event-stream-read-placement",
      message: diagMessage("loom.event-stream-read-placement", { where }),
      source: `${ctx.name}/${where}`,
      origin: origin ?? ctx.origin,
    });
  const readsIn = (body: readonly WorkflowStmtIR[]): Read[] => {
    const out: Read[] = [];
    for (const top of body)
      walkWorkflowStmtsDeep(top, (s) => {
        if (s.kind === "event-stream-let") out.push(s);
      });
    return out;
  };

  for (const h of ctx.queryHandlers ?? []) {
    const reads = readsIn(h.statements);
    if (reads.length === 0) continue;
    const returned =
      !h.extern && h.returnType && pagedReturn(h.returnType) && eventStreamBodyIsPure(h)
        ? eventStreamReadStmt(h)
        : undefined;
    for (const s of reads) {
      if (s !== returned) misplaced(`queryHandler '${h.name}'`, s.origin);
      const agg = ctx.aggregates.find((a) => a.name === s.aggName);
      if (agg?.persistedAs === "eventLog") continue;
      diags.push({
        severity: "error",
        code: "loom.event-stream-not-event-sourced",
        message: diagMessage("loom.event-stream-not-event-sourced", {
          handler: h.name,
          repoName: s.repoName,
          aggName: s.aggName,
        }),
        source: `${ctx.name}/${h.name}`,
        origin: s.origin ?? ctx.origin,
      });
    }
  }
  for (const h of ctx.commandHandlers ?? []) {
    for (const s of readsIn(h.statements)) misplaced(`commandHandler '${h.name}'`, s.origin);
  }
  for (const wf of ctx.workflows ?? []) {
    for (const body of [
      ...wf.creates.map((c) => c.statements),
      ...wf.subscriptions.map((o) => o.statements),
    ]) {
      for (const s of readsIn(body)) misplaced(`workflow '${wf.name}'`, s.origin ?? wf.origin);
    }
  }
  // An expression read (`return Accounts.events(id)`, a domain-service body, a
  // guard): the stream binds only through a `let`.
  forEachContextExpr(ctx, ({ expr, source }) => {
    if (
      expr.kind !== "call" ||
      expr.callKind !== "repo-read" ||
      expr.repoRead?.op !== "event-stream"
    )
      return;
    diags.push({
      severity: "error",
      code: "loom.event-stream-read-placement",
      message: diagMessage("loom.event-stream-read-placement", { where: source }),
      source,
      origin: expr.origin ?? ctx.origin,
    });
  });
}

/** `loom.applier-mask-unmasked-source` — an applier of an event-sourced
 *  aggregate assigns a `mask unless` state field from an event field that
 *  carries no mask.  The event's field answers in clear on the aggregate's
 *  event stream, so the masked value can be read or rebuilt there.  `exposed`
 *  on the state field accepts it; nothing is inferred onto the event field. */
export function validateApplierMaskSources(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const agg of ctx.aggregates) {
    if (agg.persistedAs !== "eventLog") continue;
    const masked = new Set(agg.fields.filter((f) => f.maskUnless && !f.exposed).map((f) => f.name));
    if (masked.size === 0) continue;
    for (const ap of agg.appliers) {
      const ev = ctx.events.find((e) => e.name === ap.event);
      if (!ev) continue;
      const unmasked = new Set(ev.fields.filter((f) => !f.maskUnless).map((f) => f.name));
      const reported = new Set<string>();
      for (const top of ap.statements)
        walkStmtsDeep(top, (st) => {
          if (st.kind !== "assign") return;
          const field = st.target.segments[0];
          if (field === undefined || !masked.has(field)) return;
          walkExprDeep(st.value, (e) => {
            if (e.kind !== "member" || e.receiver.kind !== "ref" || e.receiver.name !== ap.param)
              return;
            if (!unmasked.has(e.member) || reported.has(`${field}/${e.member}`)) return;
            reported.add(`${field}/${e.member}`);
            diags.push({
              severity: "error",
              code: "loom.applier-mask-unmasked-source",
              message: diagMessage("loom.applier-mask-unmasked-source", {
                aggregate: agg.name,
                field,
                event: ev.name,
                eventField: e.member,
              }),
              source: `${ctx.name}/${agg.name}`,
              origin: agg.origin ?? ctx.origin,
            });
          });
        });
    }
  }
}

export function validateEventDefaults(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const stored = new Set(storedEventNames(ctx));
  for (const e of ctx.events) {
    for (const f of e.fields) {
      if (!f.default) continue;
      const source = `${ctx.name}/${e.name}.${f.name}`;
      const origin = f.origin ?? e.origin ?? ctx.origin;
      if (!stored.has(e.name)) {
        diags.push({
          severity: "error",
          code: "loom.event-default-unstored",
          message: diagMessage("loom.event-default-unstored", { event: e.name, field: f.name }),
          source,
          origin,
        });
      } else if (!isConstantDefault(f.default)) {
        diags.push({
          severity: "error",
          code: "loom.event-default-not-constant",
          message: diagMessage("loom.event-default-not-constant", { event: e.name, field: f.name }),
          source,
          origin,
        });
      }
    }
  }
}
