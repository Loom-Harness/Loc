// The rows a check of a reference asks for: those of the aggregate it names, or of each
// subtype of the base it names, by that subtype's own read scope
// (`referencedRows`, `src/ir/plan/ref-scope.ts`).

import { referencedRows } from "../../ir/plan/ref-scope.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { rowClassOf } from "./emit/mikroorm-entities.js";
import { rowRef } from "./emit/mikroorm-shared.js";

/** The rows a probe of `target` asks for: each concrete of a base by its own scope. */
export const probedRows = (
  target: EnrichedAggregateIR,
  producer: EnrichedBoundedContextIR,
): EnrichedAggregateIR[] => {
  const rows = referencedRows(target, producer.aggregates);
  return rows.length > 0 ? rows : [target];
};

/** MikroORM's count of the rows of `ids`, over the row class of each of `rows`, whose
 *  schema filters carry its read scope (`unfiltered`: its subtype alone). */
export function mikroCount(
  em: string,
  rows: readonly { name: string }[],
  ids: string,
  unfiltered: boolean,
): string {
  const counts = rows.map(
    (r) =>
      `await ${em}.count(${rowRef(rowClassOf(r.name))}, { id: { $in: ${ids} } }${unfiltered ? ", { filters: false }" : ""})`,
  );
  return counts.length === 1 ? counts[0]! : counts.map((c) => `(${c})`).join(" + ");
}
