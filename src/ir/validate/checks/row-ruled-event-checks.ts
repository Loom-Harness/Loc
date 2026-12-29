// ---------------------------------------------------------------------------
// Row rules leaving the aggregate (`src/ir/plan/row-ruled-events.ts`).
//
//   loom.ui-listener-row-ruled-field  — a ui listener reads a field of an
//                                       event whose source is row-ruled.
//   loom.ui-listener-visitor-field    — the same read, in a ui a visitor uses
//                                       without signing in.
//   loom.ui-listener-tagged-field     — a ui listens to an event with a
//                                       `sensitive(…)` field: the push writes no
//                                       disclosure entry.
//   loom.projection-row-ruled-source  — a folded projection folds such an
//                                       event: its rows would be readable by
//                                       callers the source's rule excludes.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { requiresSignIn } from "../../plan/entry-surface.js";
import { visitorReach } from "../../plan/public-pages.js";
import { noticeEvents, rowRuledEvents } from "../../plan/row-ruled-events.js";
import { visitorStreamTypes } from "../../plan/visitor-stream.js";
import type { EnrichedLoomModel, EnrichedSystemIR, ExprIR } from "../../types/loom-ir.js";
import { isMaterializedProjection } from "../../types/loom-ir.js";
import { eventKey, eventsByKey, heardKey } from "../../util/event-key.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { perTenancy } from "./per-tenancy.js";

/** The first field `e` reads off the listener's event binding. */
function readOff(e: ExprIR, bind: string): string | undefined {
  let found: string | undefined;
  walkExprDeep(e, (n) => {
    if (n.kind === "member" && n.receiver.kind === "ref" && n.receiver.name === bind) {
      found ??= n.member;
    }
  });
  return found;
}

/** A visitor receives a public event as a notice (`visitorStreamTypes`), so a
 *  ui served without sign-in over a backend that requires it reads no field. */
function checkVisitorReads(
  sys: EnrichedSystemIR,
  contexts: EnrichedSystemIR["subdomains"][number]["contexts"],
  noticed: ReadonlySet<string>,
  diags: LoomDiagnostic[],
): void {
  const seen = new Set(
    contexts.flatMap((c) => [...visitorStreamTypes(c, sys).keys()].map((e) => eventKey(c.name, e))),
  );
  if (seen.size === 0) return;
  const anonymousUis = new Set(
    sys.deployables.flatMap((d) => {
      const target = sys.deployables.find((t) => t.name === d.targetName) ?? d;
      if (!d.uiName || !requiresSignIn(target, sys)) return [];
      const ui = sys.uis.find((u) => u.name === d.uiName);
      return !d.auth?.ui || (ui && visitorReach(ui).pages.size > 0) ? [d.uiName] : [];
    }),
  );
  for (const ui of sys.uis.filter((u) => anonymousUis.has(u.name))) {
    for (const n of ui.notifications ?? []) {
      // A notice for everyone is refused below, whoever uses the ui.
      const key = eventKey(n.contextName, n.eventType);
      if (!seen.has(key) || noticed.has(key)) continue;
      const field = n.toasts.map((t) => readOff(t, n.bind)).find((f) => f !== undefined);
      if (field === undefined) continue;
      diags.push({
        severity: "error",
        code: "loom.ui-listener-visitor-field",
        message: diagMessage("loom.ui-listener-visitor-field", {
          ui: ui.name,
          event: n.eventType,
          field,
        }),
        source: `${sys.name}/${ui.name}`,
      });
    }
  }
}

export function validateRowRuledEvents(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems) perTenancy(sys, diags, checkRowRuledEvents);
}

function checkRowRuledEvents(sys: EnrichedSystemIR, diags: LoomDiagnostic[]): void {
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const ruled = new Set(
    contexts.flatMap((c) => [...rowRuledEvents(c).keys()].map((e) => eventKey(c.name, e))),
  );
  const declared = eventsByKey(contexts);
  // What reaches a browser without its fields: the row-ruled events, and a
  // tenant-less event of a gated source.
  const noticed = new Set(
    contexts.flatMap((c) => [...noticeEvents(c, sys).keys()].map((e) => eventKey(c.name, e))),
  );
  for (const ui of sys.uis) {
    for (const n of ui.notifications ?? []) {
      const key = eventKey(n.contextName, n.eventType);
      if (noticed.has(key)) continue;
      const field = declared.get(key)?.fields.find((f) => (f.sensitivity?.length ?? 0) > 0);
      if (!field) continue;
      diags.push({
        severity: "error",
        code: "loom.ui-listener-tagged-field",
        message: diagMessage("loom.ui-listener-tagged-field", {
          ui: ui.name,
          event: n.eventType,
          field: field.name,
        }),
        source: `${sys.name}/${ui.name}`,
      });
    }
  }
  checkVisitorReads(sys, contexts, noticed, diags);
  if (noticed.size === 0) return;
  for (const ui of sys.uis) {
    for (const n of ui.notifications ?? []) {
      if (!noticed.has(eventKey(n.contextName, n.eventType))) continue;
      const field = n.toasts.map((t) => readOff(t, n.bind)).find((f) => f !== undefined);
      if (field === undefined) continue;
      diags.push({
        severity: "error",
        code: "loom.ui-listener-row-ruled-field",
        message: diagMessage("loom.ui-listener-row-ruled-field", {
          ui: ui.name,
          event: n.eventType,
          field,
        }),
        source: `${sys.name}/${ui.name}`,
      });
    }
  }
  for (const ctx of contexts) {
    for (const proj of ctx.projections) {
      if (!isMaterializedProjection(proj)) continue;
      const handler = proj.handlers.find((h) => ruled.has(heardKey(h, ctx.name)));
      if (!handler) continue;
      diags.push({
        severity: "error",
        code: "loom.projection-row-ruled-source",
        message: diagMessage("loom.projection-row-ruled-source", {
          name: proj.name,
          event: handler.event,
        }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
    }
  }
}
