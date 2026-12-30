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
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import { isValueCollectionType } from "../../ir/util/value-collections.js";
import { lowerFirst, upperFirst } from "../../util/naming.js";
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
  /** Tells apart the locals of a part that sits at several places: its path, and its
   *  number among all places.  `""` for a part at one. */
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
  const places = everyPath(agg);
  const holder = at?.part ?? agg;
  return holder.contains.flatMap((containment): PartPlace[] => {
    const part = agg.parts.find((p) => p.name === containment.partName);
    if (!part) return [];
    const path = [...(at?.path ?? []), containment.name];
    const nth = places.findIndex((p) => p.path === path.join("."));
    const joined = path.map((s, i) => (i === 0 ? s : upperFirst(s))).join("");
    const once = places.filter((p) => p.part === part.name).length === 1;
    // One method loads every level, so a part at several places is loaded through locals
    // named after its path and numbered: `box.inner` and `boxInner` spell one word.
    const local = !at
      ? storedLocal(containment.name)
      : once
        ? nestedLocal(agg, at.part, containment)
        : `__${joined}__${nth + 1}`;
    return [
      {
        containment,
        part,
        key: clauseKey(agg, holder.name, containment, table),
        local,
        suffix: once ? "" : `${upperFirst(joined)}${nth + 1}`,
        path,
      },
    ];
  });
}

/** Every place in the tree of `agg`: the clauses from the aggregate down, and the part. */
function everyPath(agg: AggregateIR): { path: string; part: string }[] {
  const walk = (contains: readonly ContainmentIR[], above: readonly string[]) =>
    contains.flatMap((c): { path: string; part: string }[] => {
      const path = [...above, c.name];
      const part = agg.parts.find((p) => p.name === c.partName);
      return part ? [{ path: path.join("."), part: part.name }, ...walk(part.contains, path)] : [];
    });
  return walk(agg.contains, []);
}

/** The stem of the locals the containment `nc` of `part` is loaded through, where `nc`'s
 *  part sits at one place.  One method loads every level, so a name that the root or
 *  another part gives a list or a part of its own takes its part's name in front: `box` of
 *  `Line` is `lineBox`. */
function nestedLocal(agg: AggregateIR, part: EntityPartIR, nc: ContainmentIR): string {
  const loaded = [
    ...agg.fields.filter((f) => isRefCollectionType(f.type) || isValueCollectionType(f.type)),
    ...agg.contains,
    ...agg.parts.filter((p) => p.name !== part.name).flatMap((p) => p.contains),
  ];
  return loaded.some((m) => m.name === nc.name)
    ? `__${lowerFirst(part.name)}${upperFirst(nc.name)}__0`
    : storedLocal(nc.name);
}

/** The owner's id on `row`, a row of this place. */
export const rowOwner = ({ key: { key } }: PartPlace, row: string): string =>
  `${row}.${key.prop}${key.nullable ? "!" : ""}`;

/** Drizzle: what holds of the rows of this place whose owner is `id`, or is one of `ids`. */
export function drizzlePartHeld(
  { key: { key, clause } }: PartPlace,
  table: string,
  owner: { id: string } | { ids: string },
): string[] {
  const column = `${table}.${key.prop}`;
  const held =
    "id" in owner ? `${T.eq}(${column}, ${owner.id})` : `${T.inArray}(${column}, ${owner.ids})`;
  return clause === undefined
    ? [held]
    : [held, `${T.eq}(${table}.${CLAUSE_PROP}, ${JSON.stringify(clause)})`];
}

/** The same as one condition. */
export function drizzlePartRows(...of: Parameters<typeof drizzlePartHeld>): string {
  const held = drizzlePartHeld(...of);
  return held.length === 1 ? held[0]! : `${T.and}(${held.join(", ")})`;
}

/** MikroORM: the entries of the filter for the same rows; `owner` is an id or a
 *  `{ $in: … }`. */
export function mikroPartEntries({ key: { key, clause } }: PartPlace, owner: string): string {
  const named = clause === undefined ? "" : `, ${CLAUSE_PROP}: ${JSON.stringify(clause)}`;
  return `${key.prop}: ${owner}${named}`;
}

export const mikroPartRows = (place: PartPlace, owner: string): string =>
  `{ ${mikroPartEntries(place, owner)} }`;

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
