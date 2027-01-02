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
import type { BoundedContextIR, ExprIR, TypeIR } from "../../types/loom-ir.js";
import { declaresMask } from "../../util/mask-of.js";
import { walkExprDeep } from "../../util/walk.js";
import { searchedFields } from "../../util/word-search.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const entityName = (t: TypeIR): string | undefined =>
  t.kind === "optional" ? entityName(t.inner) : t.kind === "entity" ? t.name : undefined;

export function validateWordSearch(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const reported = new Set<string>();
  const check = (
    condition: ExprIR | undefined,
    row: string | undefined,
    source: string,
    origin: LoomDiagnostic["origin"],
  ): void => {
    if (!condition) return;
    walkExprDeep(condition, (e) => {
      for (const searched of searchedFields(e)) {
        const owner = searched.row ? entityName(searched.row) : row;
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
          source,
          origin,
        });
      }
    });
  };
  for (const c of ctx.criteria)
    check(c.body, entityName(c.targetType), `${ctx.name}/criterion/${c.name}`, c.origin);
  for (const r of ctx.retrievals)
    check(r.where, entityName(r.targetType), `${ctx.name}/retrieval/${r.name}`, r.origin);
  for (const p of ctx.projections)
    check(p.query?.filter, p.query?.source, `${ctx.name}/projection/${p.name}`, p.origin);
}
