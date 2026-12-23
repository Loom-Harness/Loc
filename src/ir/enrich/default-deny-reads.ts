// Phase ⑥ — the compiler-derived reads fail CLOSED under `denyByDefault`,
// and a built-in aggregate's reads and operations fail closed under
// every enforcement: reads until a `read` line gates them, operations until a
// `write` line does.
//
// Every concrete aggregate serves a list read (`GET /<aggs>`, backed by the
// repository find `all` — usually the one `ensureFindAll` injects) and a by-id
// read (`GET /<aggs>/{id}`).  Under `enforcement: denyByDefault`, on a context
// hosted by an `auth: required` backend, a read the author declared no gate
// for must not serve "any authenticated caller": it is refused with 403 at
// runtime.  This pass marks the repository (`readsDefaultDenied`) and stamps
// the synthesised deny gate on an ungated `all` (`defaultDenied`), so the list
// read is denied by the SAME gate path every backend already renders for an
// author-written `find all … requires …`.  The by-id read's deny gate is
// synthesised on demand from the flag (`byIdRouteFind`, `read-gates.ts`).
//
// Runs AFTER `ensureHistoryFind` (inside `enrichContext`): history copies the
// list read's AUTHOR gate, and `loom.audit-history-ungated` keeps reporting an
// ungated history exactly as before — this pass does not widen into it.
//
// The build is non-breaking for one release (owner decision 2026-10-11): the
// validator WARNS (`loom.default-deny-list-ungated` /
// `loom.default-deny-by-id-ungated`) and tells the author which declaration
// restores access.

import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import type { EnrichedSubdomainIR, QueryHandlerIR, SystemIR } from "../types/loom-ir.js";
import { type HandlerActionContext, handlerAction } from "../util/handler-action.js";
import { DEFAULT_DENY_GATE, defaultDenyGuardedContexts } from "../util/read-gates.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { applyPolicyWriteGates } from "./policy-write-gates.js";

export function applyDefaultDenyReads(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  const guarded = defaultDenyGuardedContexts(sys);
  return {
    ...m,
    contexts: m.contexts.map((c) => {
      // A built-in is refused until a `policy` line gates it, whatever the
      // enforcement.
      const builtins = new Set(c.aggregates.filter((a) => a.builtin).map((a) => a.name));
      const denies = (aggregateName: string): boolean =>
        guarded.has(c.name) || builtins.has(aggregateName);
      if (!c.repositories.some((r) => denies(r.aggregateName))) return c;
      // An author's `write` line is already on the operations; a built-in
      // without one takes the deny gate on each of them.
      const written = new Set(c.policyWriteGates?.map((g) => g.aggregate));
      const unwritten = [...builtins]
        .filter((name) => !written.has(name))
        .map((aggregate) => ({
          aggregate,
          gate: DEFAULT_DENY_GATE(),
          source: `write ${aggregate}`,
        }));
      const repositories = c.repositories.map((r) =>
        denies(r.aggregateName)
          ? {
              ...r,
              readsDefaultDenied: true as const,
              finds: r.finds.map((f) =>
                f.name === "all" && !f.requires
                  ? { ...f, requires: DEFAULT_DENY_GATE(), defaultDenied: true }
                  : f,
              ),
            }
          : r,
      );
      const ctx = { aggregates: c.aggregates, repositories };
      return {
        ...c,
        aggregates: applyPolicyWriteGates(c.aggregates, unwritten),
        repositories,
        queryHandlers: c.queryHandlers.map((h) =>
          withTrailDenyGate(withListDenyGate(h, ctx), builtins.has(AUDIT_ENTRY_AGGREGATE)),
        ),
      };
    }),
  };
}

/** A query handler whose body is the list read (`Repo.all(…)`) is that read
 *  behind a route: it refuses whom the list read refuses, with the read's own
 *  sentence (`Forbidden: find all`), before the read. */
function withListDenyGate<H extends QueryHandlerIR>(h: H, ctx: HandlerActionContext): H {
  const action = handlerAction(h, ctx);
  if (action?.kind !== "find" || !action.find.defaultDenied) return h;
  const gated = h.statements.some(
    (s) => s.kind === "requires" && s.readGateOf === action.aggregate.name,
  );
  if (gated) return h;
  return {
    ...h,
    statements: [
      {
        kind: "requires",
        expr: DEFAULT_DENY_GATE(),
        source: `find ${action.find.name}`,
        readGateOf: action.aggregate.name,
      },
      ...h.statements,
    ],
  };
}

/** A query handler that reads a row's history (`Repo.history(id)`) reads
 *  `AuditEntry` rows: with no `policy { read AuditEntry … }` line on the body
 *  already, it is refused, as every read of that store is. */
function withTrailDenyGate(h: QueryHandlerIR, keepsStore: boolean): QueryHandlerIR {
  if (!keepsStore || h.extern) return h;
  let readsTrail = false;
  for (const st of h.statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "history-let") readsTrail = true;
    });
  if (!readsTrail) return h;
  if (h.statements.some((s) => s.kind === "requires" && s.readGateOf === AUDIT_ENTRY_AGGREGATE))
    return h;
  return {
    ...h,
    statements: [
      {
        kind: "requires",
        expr: DEFAULT_DENY_GATE(),
        source: "find history",
        readGateOf: AUDIT_ENTRY_AGGREGATE,
      },
      ...h.statements,
    ],
  };
}
