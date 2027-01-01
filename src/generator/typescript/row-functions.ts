// The functions of a repository module between a stored row and its instance, one per class:
//
//   const orderLineFromRow = (row: typeof schema.orderLines.$inferSelect) => OrderLine._rehydrate({ … });
//   const orderFromRow = (row: …, rest: { lines: OrderLine[] }) => Order._rehydrate({ …, ...rest });
//   const orderToRow = (order: Order) => ({ … });
//
// Every read and every write of the module goes through them.  What a row does not hold itself
// (`GivenMember`) the caller hands in as `rest`.

import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../../ir/util/value-collections.js";
import { DOMAIN_NAMES, tsTableConst } from "../_symbols/plan.js";
import { asRead, keepLoadedLine, keepsRowsBelow } from "./child-rows.js";
import { markLoaded } from "./marked-rows.js";
import { type PartPlace, placesBelow } from "./part-rows.js";
import { domainClassType } from "./render-module-expr.js";
import {
  type GivenMember,
  givenOfPart,
  givenOfRoot,
  partOfRow,
  payloadShown,
  REST,
  ROW,
  type RowStore,
  rootOfRow,
  storedLocal,
  valueCollectionElementExpr,
} from "./repository-find-hydrate.js";
import { repoTableName } from "./repository-find-predicate.js";
import { T } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** The rows of a Drizzle module, each list and part in a table of its own. */
export const drizzleRows = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): RowStore => {
  const rowOf = (table: string): string => `typeof ${T.schema}.${table}.$inferSelect`;
  return {
    root: rowOf(repoTableName(agg, ctx)),
    part: (part) => rowOf(tsTableConst(part.name)),
    list: (list) => rowOf(list.tableConst),
    own: () => undefined,
  };
};

/** Every place of a part in the tree of `agg`. */
const allPlaces = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at?: PartPlace,
): readonly PartPlace[] =>
  placesBelow(agg, ctx, at).flatMap((place) => [place, ...allPlaces(agg, ctx, place)]);

export interface RowFunction {
  readonly name: string;
  readonly lines: readonly string[];
}

/** The `…FromRow` functions of a module, and how a read calls them. */
export interface FromRow {
  readonly functions: readonly RowFunction[];
  /** The aggregate `row` makes, as the database holds it.  What is loaded beside it is in
   *  locals of this row (`lines`), or in maps by owner (`linesByParent`). */
  stored(row: string, loaded: "locals" | "maps"): string;
  /** The same, marked as loaded.  The row comes with its `xmin` where the aggregate has a part
   *  or a list (`savesAsRead`). */
  root(row: string, loaded: "locals" | "maps"): string;
  /** The same for a read whose rows nobody saves: it answers them as the abstract base. */
  readOnly(row: string, loaded: "locals" | "maps"): string;
  part(place: PartPlace, row: string): string;
  /** The parts the list `rows` makes. */
  parts(place: PartPlace, rows: string): string;
  /** An element of a value-object list. */
  element(list: ValueCollectionIR, row: string): string;
  elements(list: ValueCollectionIR, rows: string): string;
}

export function fromRow(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  store: RowStore = drizzleRows(agg, ctx),
): FromRow {
  const given = givenOfRoot(agg, ctx, store);
  const params = (row: string, rest: readonly GivenMember[]): string =>
    `${ROW}: ${row}${rest.length > 0 ? `, ${REST}: { ${rest.map((g) => `${g.name}: ${g.type}`).join("; ")} }` : ""}`;
  const functions = new Map<string, readonly string[]>();
  /** The first of `names` no other function has, or has with the same text. */
  const declare = (
    names: readonly string[],
    doc: string,
    signature: string,
    body: string,
  ): string => {
    const text = (name: string): string[] => [
      `/** ${doc} */`,
      `const ${name} = (${signature}) =>`,
      `  ${body};`,
      "",
    ];
    const name = names.find(
      (n) => !functions.has(n) || functions.get(n)!.join("\n") === text(n).join("\n"),
    )!;
    functions.set(name, text(name));
    return name;
  };
  const stem = N.stem(agg.name);
  const rootName = declare(
    [`${stem}FromRow`],
    `The ${agg.name} of a stored row.`,
    params(store.root, given),
    rootOfRow(agg, ctx, store),
  );
  const places = allPlaces(agg, ctx);
  const partNames = new Map(
    // A part the root's row holds has no rows.
    agg.contains.some((c) => store.own(c, ROW) !== undefined)
      ? []
      : places.map((place): [string, string] => {
          const { part, path, suffix } = place;
          return [
            path.join("."),
            declare(
              [`${N.stem(part.name)}FromRow`, `${N.stem(part.name)}${suffix}FromRow`],
              `The ${part.name} of a stored row.`,
              params(store.part(part), givenOfPart(agg, ctx, store, place)),
              partOfRow(agg, ctx, store, place),
            ),
          ];
        }),
  );
  const lists = [
    ...valueCollectionsFor(agg).filter((vc) => given.some((g) => g.name === vc.fieldName)),
    ...[...new Set(places.map((p) => p.part))].flatMap((part) => valueCollectionsFor(part)),
  ];
  const listNames = new Map(
    lists.map((vc): [string, string] => [
      vc.tableConst,
      declare(
        [`${N.stem(vc.voName)}FromRow`, `${vc.tableConst}FromRow`],
        `The ${vc.voName} of a stored row.`,
        `${ROW}: ${store.list(vc)}`,
        valueCollectionElementExpr(vc, ROW, ctx),
      ),
    ]),
  );
  const handed = (row: string, members: readonly GivenMember[], loaded: "locals" | "maps") =>
    members.length === 0
      ? ""
      : `, { ${members.map((g) => handedMember(agg, ctx, g, row, loaded)).join(", ")} }`;
  const stored: FromRow["stored"] = (row, loaded) =>
    `${rootName}(${row}${handed(row, given, loaded)})`;
  const part: FromRow["part"] = (place, row) =>
    `${partNames.get(place.path.join("."))}(${row}${handed(row, givenOfPart(agg, ctx, store, place), "maps")})`;
  return {
    functions: [...functions].map(([name, lines]) => ({ name, lines })),
    stored,
    root: (row, loaded) =>
      markLoaded(
        agg,
        ctx,
        asRead(agg, ctx, stored(row, loaded), { work: "this.#work", xmin: `${row}.xmin` }),
      ),
    readOnly: (row, loaded) => markLoaded(agg, ctx, stored(row, loaded)),
    part,
    parts: (place, rows) =>
      givenOfPart(agg, ctx, store, place).length === 0
        ? `${rows}.map(${partNames.get(place.path.join("."))})`
        : `${rows}.map((r) => ${part(place, "r")})`,
    element: (list, row) => `${listNames.get(list.tableConst)}(${row})`,
    elements: (list, rows) => `${rows}.map(${listNames.get(list.tableConst)})`,
  };
}

function handedMember(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  { name, from }: GivenMember,
  row: string,
  loaded: "locals" | "maps",
): string {
  if (from.kind === "beside") return `${name}: ${from.read(row)}`;
  if (from.kind === "payload") return `${name}: ${payloadShown(agg, from.field, row, ctx)}`;
  if (loaded === "maps") return `${name}: ${from.map}.get(${row}.id) ?? ${from.none}`;
  const local = storedLocal(name);
  return local === name ? name : `${name}: ${local}`;
}

const toRowName = (agg: EnrichedAggregateIR): string => `${N.stem(agg.name)}ToRow`;

/** The call that makes the row of `instance`. */
export const toRow = (agg: EnrichedAggregateIR, instance: string): string =>
  `${toRowName(agg)}(${instance})`;

/** The function `toRow` calls, answering `columns` over `aggregate`. */
export const toRowFunction = (
  agg: EnrichedAggregateIR,
  doc: string,
  columns: readonly { fieldName: string; expr: string }[],
): RowFunction => ({
  name: toRowName(agg),
  lines: [
    `/** ${doc} */`,
    `const ${toRowName(agg)} = (aggregate: ${domainClassType(agg)}) => ({`,
    ...columns.map((c) => `  ${c.fieldName}: ${c.expr},`),
    "});",
    "",
  ],
});

/** The lines of those `functions` the rest of the module, `text`, calls. */
export const calledFunctions = (functions: readonly RowFunction[], text: string): string[] =>
  [...new Map(functions.map((f) => [f.name, f])).values()]
    .filter(({ name }) => new RegExp(`\\b${name}\\b`).test(text))
    .flatMap(({ lines }) => lines);

/** Binds the aggregate a by-id load answers to `loaded`.  Where the load keeps the rows below
 *  the root for the save, they are listed first: a body that has changed the row already is
 *  answered its changed copy, and those rows are not stored yet. */
export function loadedRootLines(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  from: FromRow,
  at: { readonly indent: string; readonly row: string; readonly work: string },
): string[] {
  const { indent, row, work } = at;
  if (!keepsRowsBelow(agg)) return [`${indent}const loaded = ${from.root(row, "locals")};`];
  const read = "__read__0";
  return [
    `${indent}const ${read} = ${asRead(agg, ctx, from.stored(row, "locals"), { work, xmin: `${row}.xmin` })};`,
    keepLoadedLine(agg, ctx, { indent, work, xmin: `${row}.xmin`, read }),
    `${indent}const loaded = ${markLoaded(agg, ctx, read)};`,
  ];
}
