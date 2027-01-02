// Where a manual `resource index:` sits: whether the relational layout gives the
// field a column of its own name (one fact for the validator that refuses the
// spec and the lint that suggests it), and which tables hold that column (one
// for the migration that creates the index and the ORM schema that declares it).

import type { AggregateIR, EnrichedAggregateIR, FieldIR, ManualIndexIR } from "../types/loom-ir.js";
import { storingAggregates } from "./inheritance.js";
import { isRefCollectionType } from "./ref-collection.js";
import { isValueCollectionType } from "./value-collections.js";

/** Why `<entity>.<field>` has no column of that name, or null when it has one.
 *  `entity` is `agg` itself or one of its contained parts; `voNames` are the
 *  value objects the schema flattens. */
function indexColumnObstacle(
  agg: EnrichedAggregateIR,
  entity: string,
  field: FieldIR,
  voNames: ReadonlySet<string>,
): string | null {
  if (agg.persistedAs === "eventLog")
    return `'${agg.name}' is event-sourced, so it has no state table`;
  const shape = agg.savingShape ?? "relational";
  if (shape === "document")
    return `'${agg.name}' is stored with 'shape: document', one JSON 'data' column with no column per field`;
  // An embedded root keeps its collections on the row, one column each; its
  // parts fold into JSON columns of it.
  if (shape === "embedded" && entity !== agg.name)
    return `'${entity}' is stored inside the '${agg.name}' row ('shape: embedded'), so it has no table`;
  if (shape !== "embedded" && isRefCollectionType(field.type))
    return "a reference collection ('X id[]') is stored in a join table, which is already indexed on the referenced id";
  if (shape !== "embedded" && isValueCollectionType(field.type))
    return "a value-object collection is stored in a child table";
  const type = field.type.kind === "optional" ? field.type.inner : field.type;
  if (type.kind === "valueobject" && voNames.has(type.name))
    return `value object '${type.name}' is stored as one column per field, none of them named for '${field.name}'`;
  return null;
}

/** The name of the index a manual spec makes on `table`. */
export const manualIndexName = (
  table: string,
  columns: readonly string[],
  spec: Pick<ManualIndexIR, "search">,
): string => `${table}_${columns.join("_")}${spec.search ? "_search" : ""}_idx`;

/** Manual indexes moved to the entities whose tables hold their columns
 *  (`storingAggregates`); one naming a contained part stays on the part. */
export function onStoringEntities(
  specs: readonly ManualIndexIR[],
  pool: readonly AggregateIR[],
): ManualIndexIR[] {
  return specs.flatMap((spec): ManualIndexIR[] => {
    const agg = pool.find((a) => a.name === spec.entity);
    if (!agg) return [spec];
    return storingAggregates(agg, pool).map((a) => ({ ...spec, entity: a.name }));
  });
}

/** Why no table can carry an `index:` entry `<entity>.<field>`, or null when
 *  every table that holds the field has a column for it.  A subtype's or a
 *  base's rows may sit in other tables than its own (`storingAggregates`, the
 *  answer the migration builder places the index by). */
export function manualIndexObstacle(
  agg: EnrichedAggregateIR,
  entity: string,
  field: FieldIR,
  voNames: ReadonlySet<string>,
  pool: readonly EnrichedAggregateIR[],
): string | null {
  const holders = storingAggregates(agg, pool as EnrichedAggregateIR[]) as EnrichedAggregateIR[];
  if (holders.length === 0)
    return `'${entity}' is an abstract 'ownTable' base with no concrete subtype, so no table holds it`;
  for (const holder of holders) {
    const why = indexColumnObstacle(
      holder,
      entity === agg.name ? holder.name : entity,
      field,
      voNames,
    );
    if (why) return why;
  }
  return null;
}
