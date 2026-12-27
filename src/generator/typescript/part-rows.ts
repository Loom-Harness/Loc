// Where a stored part sits in its aggregate, and how its rows are found and written.
//
// A part contained once is keyed by its owner alone; one contained several times by the
// owner's own key and the clause's name (`src/ir/plan/part-keys.ts`).  Both adapters walk
// the containments through these places, so a read, a save and a delete of one clause name
// the same rows.

import {
  builtWithoutOwner,
  CLAUSE_PROP,
  type ClauseKey,
  clauseKey,
} from "../../ir/plan/part-keys.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ContainmentIR,
  EntityPartIR,
} from "../../ir/types/loom-ir.js";
import { tableOwnerName } from "../../ir/util/inheritance.js";
import { upperFirst } from "../../util/naming.js";
import { storedLocal } from "./stored-local.js";
import { T } from "./ts-symbols.js";

/** One clause of the containment tree, from the aggregate down. */
export interface PartPlace {
  readonly containment: ContainmentIR;
  readonly part: EntityPartIR;
  readonly key: ClauseKey;
  /** The stem of the locals that hold this clause's rows and parts: the clause's name,
   *  or its whole path where another part has a clause of that name. */
  readonly local: string;
  /** Tells apart the locals of a part loaded at several places; `""` at one. */
  readonly suffix: string;
  readonly path: readonly string[];
}

/** Every clause below `at` in the tree of `agg`, one level down. */
export function placesBelow(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  at?: PartPlace,
): readonly PartPlace[] {
  const table = tableOwnerName(agg, ctx.aggregates);
  const { names, parts } = census(agg);
  const holder = at?.part ?? agg;
  return holder.contains.flatMap((containment): PartPlace[] => {
    const part = agg.parts.find((p) => p.name === containment.partName);
    if (!part) return [];
    const path = [...(at?.path ?? []), containment.name];
    const joined = path.map((s, i) => (i === 0 ? s : upperFirst(s))).join("");
    const local = !at || names.get(containment.name) === 1 ? containment.name : joined;
    return [
      {
        containment,
        part,
        key: clauseKey(agg, holder.name, containment, table),
        local: storedLocal(local),
        suffix: parts.get(part.name) === 1 ? "" : upperFirst(joined),
        path,
      },
    ];
  });
}

/** How often each clause name, and each part, occurs in the tree. */
function census(agg: AggregateIR): { names: Map<string, number>; parts: Map<string, number> } {
  const names = new Map<string, number>();
  const parts = new Map<string, number>();
  const walk = (contains: readonly ContainmentIR[]): void => {
    for (const c of contains) {
      names.set(c.name, (names.get(c.name) ?? 0) + 1);
      parts.set(c.partName, (parts.get(c.partName) ?? 0) + 1);
      walk(agg.parts.find((p) => p.name === c.partName)?.contains ?? []);
    }
  };
  walk(agg.contains);
  return { names, parts };
}

/** The owner's id on `row`, a row of this place. */
export const rowOwner = ({ key: { key } }: PartPlace, row: string): string =>
  `${row}.${key.prop}${key.nullable ? "!" : ""}`;

/** Drizzle: the rows of this place whose owner is `id`, or is one of `ids`. */
export function drizzlePartRows(
  { key: { key, clause } }: PartPlace,
  table: string,
  owner: { id: string } | { ids: string },
): string {
  const column = `${table}.${key.prop}`;
  const held =
    "id" in owner ? `${T.eq}(${column}, ${owner.id})` : `${T.inArray}(${column}, ${owner.ids})`;
  return clause === undefined
    ? held
    : `${T.and}(${held}, ${T.eq}(${table}.${CLAUSE_PROP}, ${JSON.stringify(clause)}))`;
}

/** MikroORM: the filter for the same rows; `owner` is an id or a `{ $in: … }`. */
export function mikroPartRows({ key: { key, clause } }: PartPlace, owner: string): string {
  const named = clause === undefined ? "" : `, ${CLAUSE_PROP}: ${JSON.stringify(clause)}`;
  return `{ ${key.prop}: ${owner}${named} }`;
}

/** What the key columns of a row of this place hold.  A part built without its owner takes
 *  the owner from the tree; any other carries it. */
export function partKeyEntries(
  agg: AggregateIR,
  { key: { key, clause, others }, part, path }: PartPlace,
  varExpr: string,
  ownerIdExpr: string,
): { fieldName: string; expr: string }[] {
  const carried = path.length === 1 && !builtWithoutOwner(agg, part.name);
  return [
    { fieldName: key.prop, expr: carried ? `${varExpr}.parentId as string` : ownerIdExpr },
    ...others.map((o) => ({ fieldName: o.prop, expr: "null" })),
    ...(clause === undefined ? [] : [{ fieldName: CLAUSE_PROP, expr: JSON.stringify(clause) }]),
  ];
}
