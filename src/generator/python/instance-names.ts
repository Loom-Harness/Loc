// ---------------------------------------------------------------------------
// The words a generated module uses for the aggregate it is about: `order`,
// `order_line_rows`, `existing_order_line_ids`.
//
// Each is written under the reserved spelling `_symbols/py-locals.ts` settles,
// so a parameter the model calls `order` keeps its name and the emitted local
// moves.  The counter tells two locals of one word apart until then.
// ---------------------------------------------------------------------------

import type { AssociationIR, ContainmentIR, FieldIR } from "../../ir/types/loom-ir.js";
import { valueCollectionsFor } from "../../ir/util/value-collections.js";
import { snake } from "../../util/naming.js";

/** A local spelled `word`, or `word2` where the scope already uses it. */
export const localNamed = (word: string, n = 0): string => `__${word}__${n}`;

/** The local holding an instance of `entity`: `order`. */
export const instanceVar = (entity: { name: string }): string => localNamed(snake(entity.name));

/** Whatever holds child collections: an aggregate, or a part of one. */
interface CollectionOwner {
  readonly name: string;
  readonly fields: readonly FieldIR[];
  readonly contains: readonly ContainmentIR[];
  readonly associations?: readonly AssociationIR[];
}

/** What one element of the child collection `field` of `owner` is called: a
 *  contained part and a value object by their type, a reference by the
 *  aggregate it links.  Two collections of one type are told apart by field. */
export function childWord(owner: CollectionOwner, field: string): string {
  const words = new Map<string, string>([
    ...owner.contains.map((c): [string, string] => [c.name, snake(c.partName)]),
    ...(owner.associations ?? []).map((a): [string, string] => [
      a.fieldName,
      `${snake(a.targetAgg)}_link`,
    ]),
    ...valueCollectionsFor(owner).map((v): [string, string] => [v.fieldName, snake(v.voName)]),
  ]);
  const word = words.get(field)!;
  const shared = [...words.values()].filter((w) => w === word).length > 1;
  return shared ? `${snake(field)}_item` : word;
}

/** The loaded rows of the child collection `field` of `owner`. */
export const childRows = (owner: CollectionOwner, field: string): string =>
  localNamed(`${childWord(owner, field)}_rows`);

/** One row of the child collection `field` of `owner`. */
export const childRow = (owner: CollectionOwner, field: string): string =>
  localNamed(`${childWord(owner, field)}_row`);
