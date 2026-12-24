// Which declared fields a manual `resource index:` can sit on — whether the
// relational layout gives the field a column of its own name.  One fact for the
// validator that refuses the spec and the lint that suggests it.

import type { EnrichedAggregateIR, FieldIR } from "../types/loom-ir.js";
import { isRefCollectionType } from "./ref-collection.js";
import { isValueCollectionType } from "./value-collections.js";

/** Why `<entity>.<field>` has no column of that name, or null when it has one.
 *  `entity` is `agg` itself or one of its contained parts; `voNames` are the
 *  value objects the schema flattens. */
export function indexColumnObstacle(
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
