// ---------------------------------------------------------------------------
// The `actor` of an `AuditEntry` in a predicate over the audit store.
//
// A read shows another tenant's actor as an opaque id
// (`src/ir/plan/audit-entry-actors.ts`), but a predicate runs in SQL over the
// stored copy.  Comparing it with a value the caller supplies would answer
// whether a guessed identity is the right one, so the stored copy may only be
// tested for absence.
//
//   loom.audit-actor-compared — a criterion or row rule over `AuditEntry` reads
//       `actor` other than in `actor == null` / `actor != null`.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../../util/builtin-type-names.js";
import type { BoundedContextIR, ExprIR } from "../../types/loom-ir.js";
import { type BodyKind, eachContextBody } from "../../util/bodies.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const ACTOR = "actor";

/** The bodies that run in SQL over stored rows. */
const PREDICATES = new Set<BodyKind>([
  "criterion",
  "policy-row",
  "find-filter",
  "retrieval-filter",
  "context-filter",
]);

/** `actor` read off the entry the predicate is about. */
function readsActor(e: ExprIR): boolean {
  if (e.kind === "ref") return e.refKind === "this-prop" && e.name === ACTOR;
  if (e.kind !== "member" || e.member !== ACTOR) return false;
  const of = e.receiverType;
  return e.receiver.kind === "this" || (of.kind === "entity" && of.name === AUDIT_ENTRY_AGGREGATE);
}

const isNull = (e: ExprIR): boolean => e.kind === "literal" && e.lit === "null";

export function validateAuditActorReads(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  if (!ctx.aggregates.some((a) => a.name === AUDIT_ENTRY_AGGREGATE)) return;
  eachContextBody(ctx, {}, (b) => {
    if (!PREDICATES.has(b.kind) || b.form !== "expr") return;
    const about =
      b.kind === "criterion"
        ? b.decl.targetType.kind === "entity" && b.decl.targetType.name === AUDIT_ENTRY_AGGREGATE
        : b.source.split("/").includes(AUDIT_ENTRY_AGGREGATE);
    if (!about) return;
    // Counted, not remembered by node: an optional `actor != who` lowers to
    // `actor == null || actor != who` over ONE shared `actor` node.
    let reads = 0;
    let absenceTests = 0;
    walkExprDeep(b.expr, (e) => {
      if (readsActor(e)) reads++;
      if (e.kind !== "binary" || (e.op !== "==" && e.op !== "!=")) return;
      if (isNull(e.right) && readsActor(e.left)) absenceTests++;
      if (isNull(e.left) && readsActor(e.right)) absenceTests++;
    });
    if (reads === absenceTests) return;
    diags.push({
      severity: "error",
      code: "loom.audit-actor-compared",
      message: diagMessage("loom.audit-actor-compared", { where: b.source }),
      source: b.source,
      origin: ctx.origin,
    });
  });
}
