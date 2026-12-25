// ---------------------------------------------------------------------------
// Where a repository history read and a workflow instance read may stand.
//
// `let h = Orders.history(id)` binds one row's audit trail.  It answers a
// read, so it belongs to a `queryHandler` body, bound with `let`: that is the
// one place every backend renders it, through the same three steps as the
// derived history route (the read gate, reachability through the entity read,
// the masked-field drop).  Anywhere else — a command handler, a workflow, a
// domain service, a bare expression — no backend has a form for it.
//
//   loom.history-read-placement — the read stands outside a queryHandler
//       `let`.
//   loom.history-read-unpaged   — a handler answers a whole trail where live
//       targets alone serve it.
//   loom.history-not-audited    — the aggregate keeps no trail: it has no
//       change trail, or its response record leaves no field to diff.
//   loom.audit-history-closed   — a context keeps a trail, and no `policy`
//       line says who may read it, so every read of it is refused.
//   loom.instance-read-placement — `W.instances()` / `W.instance(k)` outside a
//       queryHandler `let`.
//   loom.instance-read-unobservable — the workflow keeps no instance rows to
//       read (no instance wire shape).
//   loom.projection-read-placement — `P.all()` / `P.get(k)` outside a
//       queryHandler `let`.
//   loom.projection-read-shape — a body read that does not fit the projection
//       it names (a key on a query-time one, the wrong arity or shape).
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { backendPlatformNames } from "../../../platform/metadata.js";
import { servedByLiveTargets } from "../../../platform/reads-through-apis.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../../util/builtin-type-names.js";
import { MEMBERSHIP_FEED_HANDLER } from "../../../util/principal.js";
import { pagedReturn } from "../../stdlib/generics.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  ProjectionIR,
  QueryHandlerIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import {
  isMaterializedProjection,
  isQueryTimeProjection,
  isSingletonProjection,
} from "../../types/loom-ir.js";
import { loweredProjection } from "../../types/lowered.js";
import { forEachContextExpr } from "../../util/model-exprs.js";
import { returnedListRead } from "../../util/paged-run.js";
import { wholeTableAggregates } from "../../util/projection-aggregate.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { mountedUis } from "./ui-framework-checks.js";

/** The primitives a query string carries as one scalar — the set the derived
 *  projection route checks. */
const QUERY_STRING_PRIMITIVES: readonly string[] = [
  "string",
  "int",
  "long",
  "bool",
  "decimal",
  "money",
  "date",
  "datetime",
  "guid",
];

/** Why a body read does not fit the projection it names, or undefined when it
 *  does.  A folded projection is read by `all()` / `get(key)`; a query-time one
 *  by `all()` when it answers rows and `get()` when it answers one aggregate
 *  row, with its declared parameters passed as `P(args)`. */
function projectionReadMisfit(
  p: ProjectionIR,
  s: Extract<WorkflowStmtIR, { kind: "projection-let" }>,
): string | undefined {
  if (isMaterializedProjection(p)) {
    return s.args !== undefined || s.single
      ? "a folded projection is read with `all()` or `get(key)`"
      : undefined;
  }
  if (!isQueryTimeProjection(p) || !isSingletonProjection(p))
    return "only an unkeyed query-time projection is read in a body";
  if (s.read.op === "one")
    return "a query-time projection has no key; read it with `all()` or `get()`";
  const { params } = loweredProjection(p);
  const declared = params.length;
  const passed = s.args?.length ?? 0;
  if (declared !== passed)
    return declared === 0
      ? "it declares no parameters"
      : `it declares ${declared} parameter${declared === 1 ? "" : "s"}, so read it as \`${p.name}(…).${s.single ? "get" : "all"}()\``;
  const carried = (t: TypeIR): boolean => {
    if (t.kind === "optional") return carried(t.inner);
    if (t.kind === "id" || t.kind === "enum") return true;
    return t.kind === "primitive" && QUERY_STRING_PRIMITIVES.includes(t.name);
  };
  const unread = params.find((q) => !carried(q.type));
  if (unread)
    return `its parameter '${unread.name}' is not a scalar a query string carries (a primitive, an id or an enum, optionally nullable), which a body read passes as it is`;
  // A body read answers what the projection's route does: one object only for
  // a whole-table aggregation, rows otherwise (a per-row `select` included).
  const shape = wholeTableAggregates(p) ? "one" : "many";
  if (shape === "one" && !s.single) return "it answers one row; read it with `get()`";
  if (shape === "many" && s.single) return "it answers rows; read them with `all()`";
  return undefined;
}

/** Every statement of a query handler, nested ones included. */
function eachQueryStmt(h: QueryHandlerIR, visit: (s: WorkflowStmtIR) => void): void {
  for (const top of h.statements) walkWorkflowStmtsDeep(top, visit);
}

type Refusal = Pick<LoomDiagnostic, "code" | "message" | "origin">;

/** The refusals of a handler that reads a whole growing list for anything but
 *  the page it answers: it answers the list, or computes from it. */
function unpagedLists(h: QueryHandlerIR, ctx: BoundedContextIR): Refusal[] {
  const rt = h.returnType;
  // `loom.paged-query-handler-shape` keeps a paged handler to its one read.
  if (rt && pagedReturn(rt)) return [];
  // The caller's own memberships: one row per org they belong to, which the
  // org switch reads whole.
  if (h.name === MEMBERSHIP_FEED_HANDLER) return [];
  const element = rt?.kind === "array" ? rt.element : undefined;
  if (element?.kind === "primitive" && element.name === "AuditEntry")
    return [
      {
        code: "loom.history-read-unpaged",
        message: diagMessage("loom.history-read-unpaged", { handler: h.name }),
      },
    ];
  const returned = element && returnedListRead(h);
  const row = element?.kind === "entity" ? element.name : "<Row>";
  const out: Refusal[] = [];
  const visit = (s: WorkflowStmtIR): void => {
    if (s.kind === "instance-let" && s.read.op === "all") {
      out.push({
        code: "loom.instance-read-unpaged",
        message:
          s === returned
            ? diagMessage("loom.instance-read-unpaged", {
                handler: h.name,
                workflow: s.workflowName,
                row,
              })
            : diagMessage("loom.instance-read-unpaged#computed", {
                handler: h.name,
                workflow: s.workflowName,
              }),
        origin: s.origin,
      });
    }
    if (s.kind === "projection-let" && s.read.op === "all" && !s.single) {
      out.push({
        code: "loom.projection-read-unpaged",
        message:
          s === returned
            ? diagMessage("loom.projection-read-unpaged", {
                handler: h.name,
                projection: s.projectionName,
                row,
              })
            : diagMessage("loom.projection-read-unpaged#computed", {
                handler: h.name,
                projection: s.projectionName,
                folded: (ctx.projections ?? []).some(
                  (x) => x.name === s.projectionName && isMaterializedProjection(x),
                ),
              }),
        origin: s.origin,
      });
    }
  };
  eachQueryStmt(h, visit);
  return out;
}

/** `loom.history-read-unpaged`, `loom.instance-read-unpaged` and
 *  `loom.projection-read-unpaged`: a queryHandler that answers a whole audit
 *  trail, every instance of a workflow or every row of a projection, in a context
 *  live targets alone serve.  Each grows without bound, so it is read a page at a
 *  time; a frozen backend or ui keeps the list it was
 *  frozen with (`servedByLiveTargets`, which the `handlers` macro asks too). */
export function validateUnpagedListReads(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const ctx of sys.subdomains.flatMap((s) => s.contexts)) {
    const lists = (ctx.queryHandlers ?? []).flatMap((h) =>
      h.extern ? [] : unpagedLists(h, ctx).map((found) => ({ h, found })),
    );
    if (lists.length === 0) continue;
    const hosts = sys.deployables.filter((d) => d.contextNames.includes(ctx.name));
    const backends = hosts.filter((d) => backendPlatformNames().includes(d.platform));
    const readers = sys.deployables.filter(
      (d) => backends.includes(d) || backends.some((b) => b.name === d.targetName),
    );
    const live = servedByLiveTargets({
      backends: backends.map((d) => d.platform),
      uis: readers.flatMap((d) =>
        mountedUis(sys, d).map(({ ui }) => ({
          platform: d.platform,
          framework: ui.framework,
          design: d.design,
        })),
      ),
    });
    if (!live) continue;
    for (const { h, found } of lists)
      diags.push({
        severity: "error",
        code: found.code,
        message: found.message,
        source: `${ctx.name}/${h.name}`,
        origin: found.origin ?? ctx.origin,
      });
  }
}

/** A trail is recorded that nobody can read: closed is the safe default, but a
 *  history route that refuses every caller is rarely meant. */
export function validateTrailReadable(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const keepsStore = ctx.aggregates.some((a) => a.builtin && a.name === AUDIT_ENTRY_AGGREGATE);
  if (!keepsStore || ctx.policyReadGates.some((g) => g.aggregate === AUDIT_ENTRY_AGGREGATE)) return;
  const trailed = ctx.repositories.filter((r) => r.historyFind).map((r) => r.aggregateName);
  if (trailed.length === 0) return;
  diags.push({
    severity: "warning",
    code: "loom.audit-history-closed",
    message: diagMessage("loom.audit-history-closed", {
      context: ctx.name,
      aggregates: trailed.map((n) => `'${n}'`).join(", "),
    }),
    source: `${ctx.name}/${trailed[0]}`,
    origin: ctx.aggregates.find((a) => a.name === trailed[0])?.origin,
  });
}

export function validateHistoryReads(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const misplaced = (where: string, origin: LoomDiagnostic["origin"]) =>
    diags.push({
      severity: "error",
      code: "loom.history-read-placement",
      message: diagMessage("loom.history-read-placement", { where }),
      source: `${ctx.name}/${where}`,
      origin: origin ?? ctx.origin,
    });
  const each = (body: readonly WorkflowStmtIR[], visit: (s: WorkflowStmtIR) => void) => {
    for (const top of body) walkWorkflowStmtsDeep(top, visit);
  };

  // An `AuditEntry` return needs the entry record, which a backend emits
  // beside the history route of a change-audited aggregate in this context.
  const keepsTrail = ctx.repositories.some((r) => r.historyFind);
  for (const h of ctx.queryHandlers ?? []) {
    const rt = h.returnType;
    const row = rt?.kind === "array" ? rt.element : rt ? pagedReturn(rt)?.arg : undefined;
    if (!keepsTrail && row?.kind === "primitive" && row.name === "AuditEntry")
      diags.push({
        severity: "error",
        code: "loom.audit-entry-position",
        message: diagMessage("loom.audit-entry-position#unaudited", {
          handler: h.name,
          context: ctx.name,
        }),
        source: `${ctx.name}/${h.name}`,
        origin: ctx.origin,
      });
  }
  for (const h of ctx.queryHandlers ?? []) {
    eachQueryStmt(h, (s) => {
      if (s.kind !== "history-let") return;
      const repo = ctx.repositories.find((r) => r.name === s.repoName);
      if (repo?.historyFind) return;
      diags.push({
        severity: "error",
        code: "loom.history-not-audited",
        message: diagMessage("loom.history-not-audited", {
          handler: h.name,
          repoName: s.repoName,
          aggName: s.aggName,
        }),
        source: `${ctx.name}/${h.name}`,
        origin: s.origin ?? ctx.origin,
      });
    });
  }
  for (const h of ctx.queryHandlers ?? []) {
    eachQueryStmt(h, (s) => {
      if (s.kind !== "instance-let") return;
      const wf = ctx.workflows.find((w) => w.name === s.workflowName);
      if (wf?.instanceWireShape) return;
      diags.push({
        severity: "error",
        code: "loom.instance-read-unobservable",
        message: diagMessage("loom.instance-read-unobservable", {
          handler: h.name,
          workflow: s.workflowName,
        }),
        source: `${ctx.name}/${h.name}`,
        origin: s.origin ?? ctx.origin,
      });
    });
  }
  for (const h of ctx.queryHandlers ?? []) {
    eachQueryStmt(h, (s) => {
      if (s.kind !== "projection-let") return;
      const p = (ctx.projections ?? []).find((x) => x.name === s.projectionName);
      const reason = p ? projectionReadMisfit(p, s) : undefined;
      if (!reason) return;
      diags.push({
        severity: "error",
        code: "loom.projection-read-shape",
        message: diagMessage("loom.projection-read-shape", {
          handler: h.name,
          projection: s.projectionName,
          reason,
        }),
        source: `${ctx.name}/${h.name}`,
        origin: s.origin ?? ctx.origin,
      });
    });
  }
  const projectionMisplaced = (where: string, origin: LoomDiagnostic["origin"]) =>
    diags.push({
      severity: "error",
      code: "loom.projection-read-placement",
      message: diagMessage("loom.projection-read-placement", { where }),
      source: `${ctx.name}/${where}`,
      origin: origin ?? ctx.origin,
    });
  const instanceMisplaced = (where: string, origin: LoomDiagnostic["origin"]) =>
    diags.push({
      severity: "error",
      code: "loom.instance-read-placement",
      message: diagMessage("loom.instance-read-placement", { where }),
      source: `${ctx.name}/${where}`,
      origin: origin ?? ctx.origin,
    });
  for (const h of ctx.commandHandlers ?? []) {
    each(h.statements, (s) => {
      if (s.kind === "history-let") misplaced(`commandHandler '${h.name}'`, s.origin ?? ctx.origin);
      if (s.kind === "instance-let")
        instanceMisplaced(`commandHandler '${h.name}'`, s.origin ?? ctx.origin);
      if (s.kind === "projection-let")
        projectionMisplaced(`commandHandler '${h.name}'`, s.origin ?? ctx.origin);
    });
  }
  for (const wf of ctx.workflows ?? []) {
    const bodies = [
      ...wf.creates.map((c) => c.statements),
      ...wf.subscriptions.map((o) => o.statements),
    ];
    for (const body of bodies) {
      each(body, (s) => {
        if (s.kind === "history-let") misplaced(`workflow '${wf.name}'`, s.origin ?? wf.origin);
        if (s.kind === "instance-let")
          instanceMisplaced(`workflow '${wf.name}'`, s.origin ?? wf.origin);
        if (s.kind === "projection-let")
          projectionMisplaced(`workflow '${wf.name}'`, s.origin ?? wf.origin);
      });
    }
  }
  // An expression read (`return Orders.history(id)`, a domain-service body, a
  // guard): history binds only through a `let`.
  forEachContextExpr(ctx, ({ expr, source }) => {
    if (expr.kind !== "call" || expr.callKind !== "repo-read" || expr.repoRead?.op !== "history")
      return;
    diags.push({
      severity: "error",
      code: "loom.history-read-placement",
      message: diagMessage("loom.history-read-placement", { where: source }),
      source,
      origin: expr.origin ?? ctx.origin,
    });
  });
}
