import { macroNameOf } from "../../types/origin.js";
import { isDerivedGate } from "../../util/op-gates.js";
// ---------------------------------------------------------------------------
// Update-gate bypass lint (audit D3,
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/2026-09-10-claimshub-dev-experience.md; helpdesk eval H-01 for the `when` / `precondition` gates).
//
// THE SHAPE.  `crud` synthesises a generic `update(...)` that assigns every
// writable update field.  When the author then grows a guarded state-machine
// operation on the same aggregate —
//
//     aggregate Claim has crud {
//       status: ClaimStatus
//       operation approve() {
//         requires currentUser.permissions.contains(permissions.claimsApprove)
//         precondition status == UnderReview
//         status := Approved
//       }
//     }
//
// — `POST /claims/{id}/update {"status":"Approved"}` writes `status` at
// whatever gate the *update* carries, skipping both the `requires` on
// `approve()` and its `precondition`.  It is a state-machine bypass, not only
// an authorization one, and `has crud(requires: <Policy>)` does not close
// it: that gate is per-member and identical across create/update/destroy,
// while the update still writes every field.
//
// WHY A WARNING, AND NOT AN AUTO-EXCLUSION.  Teaching `writableUpdateFields`
// to drop any field a gated operation assigns would hide the answer: a field
// with no modifier is DECLARED `editable`, and whether `update` takes it would
// no longer be readable off the field, only off every operation body.
//
// THE REMEDY is to leave `has crud`: it is for a record without a lifecycle,
// and a gated transition is one.  The aggregate then writes its own `create`
// and `update`, without the field.  No access word closes the bypass and keeps
// the transition: an `immutable` field is given once, at creation, and
// `approve()` could not assign it (`loom.assign-to-immutable`).
//
// SCOPE — an operation that GATES the field.  Three gate shapes count, each
// a declared claim by the author that the field moves only under a condition:
//
//   * `requires …`            — an authorization gate on the operation;
//   * `when …`                — the canCommand state gate (the canonical state
//                               machine, `operation close() when status ==
//                               Resolved { status := Closed }`, helpdesk eval
//                               H-01);
//   * `precondition …` that READS the field it assigns and no operation
//                               parameter — the same state-machine shape spelled
//                               in the body (`precondition status == Open;
//                               status := Resolved`), i.e. exactly what a `when`
//                               may say.  Reading it through a `function` or
//                               `derived` of the aggregate counts the same.
//
// A `precondition` over OTHER fields only, or one that compares the field with
// an argument (`precondition stockLevel >= qty`), validates the call's inputs
// rather than gating the field's state, so it does not count.
// A field the generic update alone writes — no gated operation touches it — is
// ordinary editable data and never fires.
//
// CREATE.  The field is on the create input too (every update-writable field
// is), so a client can also seed any state at `POST /<plural>`.  Writing the
// `create` by hand closes that half as well.
//
// SEVERITY — a counted WARNING, not an advisory hint.  Each trigger is a
// real bypass of a gate the author wrote, and none has a legitimate reading
// (a transition gated on its own route but open on another is a hole, not a
// design).  Warnings never affect an exit code, and the code name stays
// `…-suggestion` for stability of anything keyed on it.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedDeclaredSystemIR,
  ExprIR,
  OperationIR,
  StmtIR,
} from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { walkReachedExprs } from "../../util/reached-exprs.js";
import { walkExprDeep, walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The `update` operation `crud` synthesised on this aggregate, if any.
 *  Identified by its macro origin rather than by name alone, so a HAND-WRITTEN
 *  `operation update(...)` — which the author gates themselves — is not
 *  mistaken for the generic mass-assigning one. */
function crudishUpdate(agg: EnrichedAggregateIR): OperationIR | undefined {
  return agg.operations.find((op) => op.name === "update" && macroNameOf(op.origin) === "crud");
}

/** Aggregate-field names this body writes with a bare `field := …`.  Rides
 *  `walkStmtsDeep` so an assignment nested in a `variant-match` arm or a
 *  block-bodied lambda counts, rather than a hand-rolled one-level scan. */
function assignedFieldNames(statements: readonly StmtIR[]): Set<string> {
  const out = new Set<string>();
  const visit = (s: StmtIR): void => {
    if (s.kind !== "assign") return;
    // Single-segment path ⇒ the aggregate's own field.  A deeper path
    // (`part.field`) writes through a containment, which the generic update
    // never touches (it assigns only wire-shape scalars).
    if (s.target.segments.length === 1 && s.target.segments[0]) {
      out.add(s.target.segments[0]);
    }
  };
  for (const s of statements) walkStmtsDeep(s, visit);
  return out;
}

/** True when `e` is a pure state predicate over the field `fName` — it reads
 *  that field and no operation parameter (the shape `when` itself requires).  A
 *  read inside a `function` or a `derived` of the aggregate that `e` uses counts:
 *  `precondition isMutable()` gates the field as `precondition status == Draft`
 *  does.  A function's own parameters are not the operation's; what the
 *  operation passes for them is in `e`. */
function isStateGateOn(e: ExprIR, fName: string, agg: EnrichedAggregateIR): boolean {
  let readsField = false;
  let readsParam = false;
  walkReachedExprs(e, agg, (x) => {
    if (x.kind === "ref" && x.refKind === "this-prop" && x.name === fName) readsField = true;
  });
  walkExprDeep(e, (x) => {
    if (x.kind === "ref" && x.refKind === "param") readsParam = true;
  });
  return readsField && !readsParam;
}

type Gate = "requires" | "when" | "precondition";

/** The body of each aggregate operation and `create` of the context. */
function operationBodies(ctx: EnrichedBoundedContextIR): Map<OperationIR, readonly StmtIR[]> {
  const out = new Map<OperationIR, readonly StmtIR[]>();
  eachContextBody(
    ctx,
    {
      expr: "a transition is a statement",
      workflow: "a workflow or handler moves a field through the aggregate's operation",
      test: "a test calls the operations; it declares no route",
      destroy: "nothing it writes is read again",
      "part-operation": "crud's update writes the aggregate's own fields only",
      applier: "a fold replays what an operation decided, and carries no gate",
      observer: "it runs beside an operation, and carries no gate",
      "read-observer": "it runs beside a read, and carries no gate",
      "domain-service": "it holds no aggregate field to assign",
      function: "it answers a value and assigns nothing",
    },
    (b) => {
      if (b.form !== "stmts") return;
      if (b.kind === "operation" || b.kind === "create") out.set(b.decl, b.stmts);
    },
  );
  return out;
}

/** Which gate on `op` guards the transition of `fName`, if any — see SCOPE. */
function gateKind(
  op: OperationIR,
  body: readonly StmtIR[],
  fName: string,
  agg: EnrichedAggregateIR,
): Gate | undefined {
  if (body.some((s) => s.kind === "requires" && !isDerivedGate(s))) {
    return "requires";
  }
  if (op.when) return "when";
  let pre = false;
  for (const s of body) {
    walkStmtsDeep(s, (x) => {
      if (x.kind === "precondition" && isStateGateOn(x.expr, fName, agg)) pre = true;
    });
  }
  return pre ? "precondition" : undefined;
}

export function validateUpdateGateSuggestions(
  sys: EnrichedDeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      const bodies = operationBodies(ctx);
      const assigned = (op: OperationIR) => assignedFieldNames(bodies.get(op) ?? []);
      for (const agg of ctx.aggregates) {
        const update = crudishUpdate(agg);
        if (!update) continue;
        // What the generic update actually writes — the fields
        // `writableUpdateFields` admitted, read off the emitted body.
        const massAssigned = assigned(update);
        // The same fields on `create`, unless the author wrote that one.
        const seeded = new Set(
          agg.creates
            .filter((c) => macroNameOf(c.origin) === "crud")
            .flatMap((c) => [...assigned(c)]),
        );
        if (massAssigned.size === 0) continue;

        // Deterministic order: declared field order, then declared operation
        // order, so a multi-hit aggregate reports stably.
        for (const f of agg.fields) {
          if (!massAssigned.has(f.name)) continue;
          let hit: { op: OperationIR; gate: Gate } | undefined;
          for (const op of agg.operations) {
            if (op === update || op.visibility === "private") continue;
            if (!assigned(op).has(f.name)) continue;
            const gate = gateKind(op, bodies.get(op) ?? [], f.name, agg);
            if (gate) {
              hit = { op, gate };
              break;
            }
          }
          if (!hit) continue;
          diags.push({
            severity: "warning",
            code: "loom.update-gate-suggestion",
            message: diagMessage("loom.update-gate-suggestion", {
              name: agg.name,
              fName: f.name,
              opName: hit.op.name,
              gate: hit.gate,
              onCreate: seeded.has(f.name),
              hasDefault: f.default !== undefined,
            }),
            source: `${ctx.name}/${agg.name}`,
            origin: agg.origin,
          });
        }
      }
    }
  }
}
