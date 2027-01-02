// ---------------------------------------------------------------------------
// `matches(q, title, note)` over a field some callers are not shown.
//
//   loom.word-search-masked — a hit tells the caller a word of the hidden value,
//                             so the field is refused.  A criterion that compares
//                             such a field is held to its mask as a whole (403);
//                             for a search box that would close the list to
//                             everyone else.
//
// The position and the arguments are phase ④'s (`validators/word-search.ts`); that
// each field is a column is the queryable subset's (`firstNonQueryableNode`).
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { BoundedContextIR, TypeIR } from "../../types/loom-ir.js";
import { type Body, eachContextBody } from "../../util/bodies.js";
import { declaresMask } from "../../util/mask-of.js";
import { walkExprDeep } from "../../util/walk.js";
import { searchedFields } from "../../util/word-search.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const entityName = (t: TypeIR): string | undefined =>
  t.kind === "optional" ? entityName(t.inner) : t.kind === "entity" ? t.name : undefined;

/** The entity whose row the condition `b` tests. */
const testedRow = (b: Body): string | undefined => {
  if (b.kind === "criterion" || b.kind === "retrieval-filter") return entityName(b.decl.targetType);
  return b.kind === "projection-filter" ? b.decl.source : undefined;
};

export function validateWordSearch(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const reported = new Set<string>();
  eachContextBody(ctx, {}, (b) => {
    if (b.form !== "expr") return;
    walkExprDeep(b.expr, (e) => {
      for (const searched of searchedFields(e)) {
        const owner = searched.row ? entityName(searched.row) : testedRow(b);
        const field = ctx.aggregates
          .find((a) => a.name === owner)
          ?.fields.find((f) => f.name === searched.field);
        const key = `${owner}.${searched.field}`;
        if (!field || !declaresMask(field) || reported.has(key)) continue;
        reported.add(key);
        diags.push({
          severity: "error",
          code: "loom.word-search-masked",
          message: diagMessage("loom.word-search-masked", { field: key }),
          source: b.source,
          ...(e.kind === "call" && e.origin ? { origin: e.origin } : {}),
        });
      }
    });
  });
}
