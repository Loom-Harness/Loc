// -------------------------------------------------------------------------
// The merge-patch UPDATE (RS-47) — which operation's request body is a JSON
// Merge Patch (RFC 7396), and which of its members a wire rule reads.
//
// An `update` operation whose body says `patch(title, note)` — what `has crud`
// writes — is a partial update, so its request body follows RFC 7396 on every
// backend:
//
//   - a key the body leaves out keeps the stored value;
//   - `null` clears an optional (`T?`) field, and is refused as
//     `"<field> is required"` (422) on a required one;
//   - any other value sets the field.
//
// The handler loads the row (it always did — the operation runs on the loaded
// aggregate), passes the stored value for every absent key, and calls the
// operation unchanged, so its gates, invariants, stamps and version check run
// exactly as for a full body.
//
// Only `patch(…)` makes one: an `update` that merely assigns each parameter to
// the same-named field is plain assignment, with every required parameter
// required.
//
// Pure, platform-neutral, browser-safe — every backend and the published
// contract read the same answer.
// -------------------------------------------------------------------------

import type { AggregateIR, ExprIR, InvariantIR, OperationIR, TypeIR } from "../types/loom-ir.js";
import { walkExprDeep } from "./walk.js";

/** One member of a merge-patch update body. */
export interface MergePatchField {
  /** The parameter name — also the wire key and the field it assigns. */
  name: string;
  type: TypeIR;
  /** `null` clears the field (a `T?` field); otherwise `null` is refused. */
  nullable: boolean;
}

/** True when `op`'s request body is a JSON Merge Patch — see the header. */
export function isMergePatchUpdate(op: OperationIR): boolean {
  return mergePatchFields(op) !== null;
}

/** True when the aggregate's `update` takes a merge patch — a backend whose
 *  update seam is per-aggregate rather than per-operation reads this. */
export function aggregateHasMergePatchUpdate(agg: Pick<AggregateIR, "operations">): boolean {
  return (agg.operations ?? []).some((op) => isMergePatchUpdate(op));
}

/** The members of a merge-patch update body, in parameter order; `null` when
 *  `op` is not one. */
export function mergePatchFields(op: OperationIR): readonly MergePatchField[] | null {
  if (!op.patch) return null;
  if (op.kind !== "mutate" || op.canonical) return null;
  if (op.returnType || op.extern) return null;
  if (op.params.length === 0) return null;
  if (op.params.some((p) => p.default !== undefined)) return null;
  return op.params.map((p) => ({
    name: p.name,
    type: p.type,
    nullable: p.type.kind === "optional",
  }));
}

/** The provenanced members of a merge-patch update.  A patch that leaves one
 *  out does not write it: the field keeps its value AND its lineage, so an
 *  update records lineage only for the members its body carries. */
export function provenancedPatchFields(op: OperationIR): readonly string[] {
  const fields = mergePatchFields(op);
  if (!fields) return [];
  const captured = new Set(
    op.statements.flatMap((s) => (s.kind === "assign" && s.prov ? [s.target.segments[0]] : [])),
  );
  return fields.map((f) => f.name).filter((n) => captured.has(n));
}

/** The request members a wire rule reads, in first-read order — the keys a
 *  merge-patch body must carry for the rule to be judged at the schema stage.
 *  A patch that leaves any of them out defers the rule to the domain floor,
 *  which judges the MERGED state (`ruleStage` in `src/ir/util/wire-policy.ts`). */
export function ruleMembers(rule: InvariantIR, available: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const visit = (e: ExprIR): void => {
    if (e.kind !== "ref") return;
    if (e.refKind !== "this-prop" && e.refKind !== "param" && e.refKind !== "this-vo-prop") return;
    if (available.has(e.name) && !out.includes(e.name)) out.push(e.name);
  };
  walkExprDeep(rule.expr, visit);
  walkExprDeep(rule.guard, visit);
  return out;
}
