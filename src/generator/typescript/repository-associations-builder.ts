// Repository association (T id[]) helpers — the one piece both the
// find and save code paths legitimately share.
//
// `T id[]` reference collections persist as many-to-many join tables;
// the find path reads them via `<field>ByOwner` maps keyed by the
// owner id, the save path diff-syncs the same rows.  These three
// pure helpers describe the shared join-table shape.

import type { AssociationIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { targetTypeName } from "../../ir/util/view-names.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { storedLocal } from "./repository-find-hydrate.js";
import { T, TT } from "./ts-symbols.js";

/** Associations (`T id[]` reference collections) declared on an
 * aggregate, persisted as many-to-many join tables.  Empty when none. */
export function associationsOf(agg: EnrichedAggregateIR): AssociationIR[] {
  return agg.associations;
}

/** Bulk-load lines for every association into `<field>ByOwner`
 * maps keyed by the owner id.  Assumes a `string[]` of owner ids named
 * `ids` is in scope.  Used by the array-returning load paths
 * (`findManyByIds`, array `find`s); `findById` loads singular lists
 * inline instead. */
export function associationMapLines(
  agg: EnrichedAggregateIR,
  dbExpr: string,
  indent: string,
  ids = "rootIds",
): string[] {
  return associationsOf(agg).flatMap((assoc) => {
    const joinConst = joinTableConstName(assoc);
    const ownerCol = joinColumnName(assoc.ownerFk);
    const targetCol = joinColumnName(assoc.targetFk);
    const rows = `${storedLocal(assoc.fieldName)}JoinRows`;
    const map = `${storedLocal(assoc.fieldName)}ByOwner`;
    return [
      `${indent}const ${rows} = await ${dbExpr}.select({ ownerId: ${T.schema}.${joinConst}.${ownerCol}, targetId: ${T.schema}.${joinConst}.${targetCol} }).from(${T.schema}.${joinConst}).where(${T.inArray}(${T.schema}.${joinConst}.${ownerCol}, ${ids})).orderBy(${T.schema}.${joinConst}.${ownerCol}, ${T.schema}.${joinConst}.${targetCol});`,
      `${indent}const ${map} = new Map<string, ${TT.Ids}.${targetTypeName(assoc)}Id[]>();`,
      `${indent}for (const r of ${rows}) {`,
      `${indent}  const list = ${map}.get(r.ownerId) ?? [];`,
      `${indent}  list.push(${T.Ids}.${targetTypeName(assoc)}Id(r.targetId));`,
      `${indent}  ${map}.set(r.ownerId, list);`,
      `${indent}}`,
    ];
  });
}
