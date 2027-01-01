// How a MikroORM repository module holds the rows it turns into instances (`RowStore`).

import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../../ir/types/loom-ir.js";
import {
  isValueCollectionType,
  type ValueCollectionIR,
  valueCollectionsFor,
} from "../../../ir/util/value-collections.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { hasRowsBelow, ROWS_BELOW } from "../child-rows.js";
import { barrel } from "../layout.js";
import { deserializeField } from "../repository-document-builder.js";
import type { RowStore } from "../repository-find-hydrate.js";
import { heldRowClassOf, partRowClassOf, valueCollectionRowClassOf } from "./mikroorm-entities.js";

const rowType = (cls: string): string => refType(tsNamed(barrel("entities"), cls));

/** The rows of a relational module: the root's value-object lists are columns of its row, and a
 *  loaded row of a part carries its lists as one json value each. */
export const mikroRows = (agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): RowStore => ({
  root: rowType(heldRowClassOf(agg, ctx)),
  part: (part) => {
    const row = rowType(partRowClassOf(part.name));
    const lists = valueCollectionsFor(part).map((vc) => JSON.stringify(vc.fieldName));
    return lists.length === 0 ? row : `Omit<${row}, ${lists.join(" | ")}>`;
  },
  list: (list: ValueCollectionIR) => rowType(valueCollectionRowClassOf(list)),
  own: (member, row) =>
    "type" in member && isValueCollectionType(member.type)
      ? deserializeField(member.type, `${row}.${member.name}`, ctx)
      : undefined,
  beside: (list, row) => deserializeField(list.type, `${row}.${list.name}`, ctx),
  ...(hasRowsBelow(agg) ? { below: ROWS_BELOW } : {}),
});
