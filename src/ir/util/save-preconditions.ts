// The save-time preconditions of an aggregate's UPDATE / DELETE.
//
// A save-time precondition (`precondition onUpdate|onDelete <expr> [else
// <Error>]`) is a predicate the store checks atomically with the write it
// guards: rendered into the `UPDATE … WHERE` / `DELETE … WHERE`, so zero
// affected rows means the precondition failed and the write answers its
// error.  Which preconditions guard which write, and which `token` field (if
// any) the write compares against its stored value — the field a transport
// carries as `If-Match` / `ETag` — are one decision for every backend, made
// here.  `test/system/save-precondition-plan-census.test.ts` forbids a target
// from reading `AggregateIR.savePreconditions` itself.  The functions live in
// `ir/util` so `ir/enrich` (which may not import `ir/plan`) can ask whether a
// write is guarded; `ir/plan/save-preconditions.ts` is the module targets
// import them from.

import type { AggregateIR, FieldIR, SavePreconditionIR } from "../types/loom-ir.js";
import { walkExprDeep } from "./walk.js";

/** The write a save-time precondition guards. */
export type SaveWrite = SavePreconditionIR["event"];

/** The save-time preconditions guarding `write` on `agg`, in declaration
 *  order (context-level and inherited first, then the aggregate's own).  An
 *  aggregate with none answers an empty list: its write is unguarded. */
export function savePreconditionsOf(
  agg: Pick<AggregateIR, "savePreconditions">,
  write: SaveWrite,
): readonly SavePreconditionIR[] {
  return (agg.savePreconditions ?? []).filter((p) => p.event === write);
}

/** True when any save-time precondition guards one of `agg`'s writes. */
export function hasSavePreconditions(agg: Pick<AggregateIR, "savePreconditions">): boolean {
  return (agg.savePreconditions ?? []).length > 0;
}

/** Every distinct `token` field of `agg` a save-time precondition reads
 *  through `persisted` (`persisted.<field>`), in first-read order.  More than
 *  one is refused (`loom.save-precondition-token-ambiguous`), so a valid model
 *  answers at most one. */
export function savePreconditionTokenFields(
  agg: Pick<AggregateIR, "savePreconditions" | "fields">,
): FieldIR[] {
  const out: FieldIR[] = [];
  for (const p of agg.savePreconditions ?? []) {
    walkExprDeep(p.predicate, (e) => {
      if (e.kind !== "member" || e.receiver.kind !== "ref") return;
      if (e.receiver.refKind !== "persisted") return;
      const field = agg.fields.find((f) => f.name === e.member && f.access === "token");
      if (field && !out.includes(field)) out.push(field);
    });
  }
  return out;
}

/** The one `token` field a save-time precondition compares against its stored
 *  value — the field a write carries as `If-Match` and a read answers as
 *  `ETag` — or undefined when no precondition reads a token. */
export function savePreconditionTokenField(
  agg: Pick<AggregateIR, "savePreconditions" | "fields">,
): FieldIR | undefined {
  return savePreconditionTokenFields(agg)[0];
}
