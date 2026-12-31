// The rows a relational save writes besides the root's, for both node adapters.
//
// Every table an aggregate owns below its root (its parts at any depth, the value-object lists
// of the root and of the parts, the reference lists) is one flat list of rows in the save, so a
// save sends a number of statements that depends on the tables and never on the rows.  Each list
// is compared with the stored rows, read after the root is written: the root's row is locked
// from there to the commit, so nothing changes them in between.  Only the difference is written.
//
// The rows of the parts and lists come from one function of the store module, `rowsBelow`.
// The load keeps what it answers, and a save that finds the root unchanged compares with that
// and reads no table (`kit/node/platform/kept-rows.ts`).  A reference list is always read:
// deleting a target takes its row away without touching the root.
//
// Removed rows go first, descendants before their parents; then the added and changed ones,
// parents before their descendants.

import type {
  AggregateIR,
  AssociationIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EntityPartIR,
} from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../../ir/util/value-collections.js";
import { upperFirst } from "../../util/naming.js";
import { jsGlobal } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { type PartPlace, placesBelow } from "./part-rows.js";
import { domainClassType } from "./render-module-expr.js";
import { associationsOf } from "./repository-associations-builder.js";
import { projectValueEntries } from "./repository-save-builder.js";
import { childTenantEntry } from "./row-tenant.js";
import { T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** One table below the root. */
export type ChildTable = {
  readonly rows: string;
  readonly storedOwner?: string;
} /** The rows of one `contains` clause: a part with several has an entry for each. */ & (
  | { readonly kind: "part"; readonly place: PartPlace }
  | { readonly kind: "values"; readonly list: ValueCollectionIR }
  | { readonly kind: "refs"; readonly assoc: AssociationIR; readonly by: string }
);

/** How an adapter reads and writes one table.  A read answers an awaited expression, a write a
 *  statement; `rows` and `ids` name a local of the generated code. */
export interface ChildTableWrites {
  /** The row of a part at `place` over the instance `varExpr`, whose owner's id is `ownerId`. */
  partRow(place: PartPlace, varExpr: string, ownerId: string): string;
  /** The stored rows of the owner: the root's `aggregate.id`, or the ids `owners` lists. */
  stored(table: ChildTable, owners: string | undefined): string;
  /** Deletes by the key the ids are of: a part's or a target's id, a list's owner. */
  remove(table: ChildTable, ids: string): string;
  write(table: ChildTable, rows: string): string;
}

/** The elements of one value-object list as rows of its child table. */
function listRows(
  agg: EnrichedAggregateIR,
  { list, items, owner }: { list: ValueCollectionIR; items: string; owner: string },
  ctx: BoundedContextIR,
): string {
  const entries = (findValueObjectInScope(ctx, list.voName)?.fields ?? []).flatMap((f) =>
    projectValueEntries(f.name, f.type, `e.${N.prop(f.name)}`, ctx, f.optional, true),
  );
  const row = [
    `${childTenantEntry(agg)}parentId: ${owner} as string`,
    `ordinal: i`,
    ...entries.map((entry) => `${entry.fieldName}: ${entry.expr}`),
  ].join(", ");
  const elements = list.optional ? `(${items} ?? [])` : items;
  return `${elements}.map((e, i) => ({ ${row} }))`;
}

/** The member of `rowsBelow` with the rows of one clause. */
export const partRowsName = (place: PartPlace): string =>
  `${N.stem(place.part.name)}${place.suffix}`;

/** The member of `rowsBelow` with the elements of one value-object list: of the root, or of the
 *  part at `place`. */
export const listRowsName = (list: ValueCollectionIR, place?: PartPlace): string =>
  `${list.tableConst}${place?.suffix ?? ""}`;

/** The type of what `rowsBelow` answers. */
export const ROWS_BELOW_TYPE = `ReturnType<typeof rowsBelow>`;

/** The tables below `agg`'s root, parents before their descendants. */
function childTables(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  partRow: ChildTableWrites["partRow"],
): { table: ChildTable; name: string; rowsExpr: string }[] {
  let instances = 0;
  type Entry = ReturnType<typeof childTables>[number];
  /** `over` spells a list of rows made for each instance of the enclosing part. */
  const partTables = (
    place: PartPlace,
    owner: { expr: string; stored?: string },
    over: (rows: string, flat: boolean) => string,
  ): Entry[] => {
    const { part, containment } = place;
    const at = `__${N.stem(part.name)}__${instances++}`;
    const held = `${owner.expr}.${N.prop(containment.name)}`;
    const items = containment.collection ? held : `(${held} ? [${held}] : [])`;
    const name = partRowsName(place);
    const stored = storedRows(name);
    const inEach = (rows: string, flat: boolean): string =>
      over(`${items}.${flat ? "flatMap" : "map"}((${at}) => ${rows})`, true);
    return [
      {
        table: { kind: "part", place, rows: rowsOf(name), storedOwner: owner.stored },
        name,
        rowsExpr: inEach(`(${partRow(place, at, `${owner.expr}.id as string`)})`, false),
      },
      ...valueCollectionsFor(part).map((list): Entry => {
        const rows = listRows(
          agg,
          { list, items: `${at}.${N.prop(list.fieldName)}`, owner: `${at}.id` },
          ctx,
        );
        const listName = listRowsName(list, place);
        return {
          table: { kind: "values", list, rows: rowsOf(listName), storedOwner: stored },
          name: listName,
          rowsExpr: inEach(rows, true),
        };
      }),
      ...placesBelow(agg, ctx, place).flatMap((nested) =>
        partTables(nested, { expr: at, stored }, inEach),
      ),
    ];
  };
  return [
    ...placesBelow(agg, ctx).flatMap((place) =>
      partTables(place, { expr: "aggregate" }, (rows) => rows),
    ),
    ...associationsOf(agg).map((assoc): Entry => {
      const name = joinTableConstName(assoc);
      const by = joinColumnName(assoc.targetFk);
      // An `X id[]` is a set, so an id held twice is one row.
      const ids = `[...new ${jsGlobal("Set")}(aggregate.${assoc.fieldName})]`;
      return {
        table: { kind: "refs", assoc, by, rows: rowsOf(name) },
        name,
        rowsExpr: `${ids}.map((id) => ({ ${childTenantEntry(agg)}${joinColumnName(assoc.ownerFk)}: aggregate.id as string, ${by}: id as string }))`,
      };
    }),
    ...valueCollectionsFor(agg).map(
      (list): Entry => ({
        table: { kind: "values", list, rows: rowsOf(list.tableConst) },
        name: list.tableConst,
        rowsExpr: listRows(
          agg,
          { list, items: `aggregate.${list.fieldName}`, owner: "aggregate.id" },
          ctx,
        ),
      }),
    ),
  ];
}

/** Whether a load of `agg`, stored relationally, keeps the rows below its root for the save: it
 *  has a part or a list of value objects, each in a table of its own. */
export const keepsRowsBelow = (agg: AggregateIR): boolean =>
  !agg.isAbstract &&
  !agg.builtin &&
  (agg.contains.length > 0 || valueCollectionsFor(agg).length > 0);

const ROWS_BELOW = "rowsBelow";

/** What the rows are kept under: two contexts may have an aggregate of one name and ids that
 *  meet. */
const keptAs = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): string =>
  JSON.stringify(`${ctx.name}.${agg.name}`);

/** The function of the store module that lists the rows a save of `agg` writes below its
 *  root, reference lists left out. */
export function rowsBelowFunction(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  partRow: ChildTableWrites["partRow"],
): string[] {
  if (!keepsRowsBelow(agg)) return [];
  return [
    `/** The rows below the root of an aggregate, as a save writes them. */`,
    `const ${ROWS_BELOW} = (aggregate: ${domainClassType(agg)}) => ({`,
    ...childTables(agg, ctx, partRow)
      .filter(({ table }) => table.kind !== "refs")
      .map(({ name, rowsExpr }) => `  ${name}: ${rowsExpr},`),
    `});`,
    "",
  ];
}

/** The line of a by-id load that asks what is kept of its row, into the local `KEPT_BELOW`. */
export const keptBelowLine = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: Readonly<Record<"indent" | "work" | "xmin", string>>,
): string =>
  `${at.indent}const ${KEPT_BELOW} = ${T.keptBelow}<${ROWS_BELOW_TYPE}>(${at.work}, ${keptAs(agg, ctx)}, id as string, ${at.xmin});`;

export const KEPT_BELOW = "__kept__0";

/** The line of a by-id load that keeps the rows below the aggregate `read`, which no body has
 *  seen yet.  `xmin` is the version its root was read with. */
export const keepLoadedLine = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: Readonly<Record<"indent" | "work" | "xmin" | "read", string>>,
): string =>
  `${at.indent}${T.keepLoaded}(${at.work}, ${keptAs(agg, ctx)}, id as string, ${at.xmin}, ${KEPT_BELOW}, () => ${ROWS_BELOW}(${at.read}));`;

/** How an adapter spells the UPDATE of a root. */
export interface RootUpdate {
  /** The local that takes the answer. */
  readonly local: string;
  /** The statement, awaited, on the condition that the root's version is `xmin` where one is
   *  given. */
  statement(xmin?: string): string;
  /** How many rows an answer says it changed. */
  count(answer: string): string;
}

/** The UPDATE of the root of `aggregate`, and the expression that says how many rows it
 *  changed. */
export function rootUpdate(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  indent: string,
  { local, statement, count }: RootUpdate,
): { readonly lines: string[]; readonly updated: string } {
  if (!keepsRowsBelow(agg))
    return { lines: [`${indent}const ${local} = ${statement()};`], updated: count(local) };
  const counted = count(`(${statement("xmin")})`);
  return {
    lines: [
      `${indent}${KEPT} = await ${T.updateKept}(work, ${keptAs(agg, ctx)}, aggregate.id as string, async (xmin) => ${counted});`,
    ],
    updated: `${KEPT}.updated`,
  };
}

/** The local that takes the answer of `rootUpdate`, declared before the root is written. */
export const keptDeclaration = (agg: EnrichedAggregateIR, indent: string): string[] =>
  keepsRowsBelow(agg)
    ? [`${indent}let ${KEPT}: ${TT.UpdatedRoot}<ReturnType<typeof ${ROWS_BELOW}>> | undefined;`]
    : [];

// The locals of the save, settled by `spellLocals`.
const KEPT = "__stored__0";
const BELOW = "__rows__0";
const rowsOf = (name: string): string => `__${name}Rows__0`;
const storedRows = (name: string): string => `__stored${upperFirst(name)}Rows__0`;
const changesOf = (name: string): string => `__${name}Changes__0`;

/** Writes what differs from the stored rows, table by table, where `isNew` is in scope and the
 *  root is written.  `synced` is a line for each part row that is written (`--trace`). */
export function childTableWrites(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  adapter: ChildTableWrites,
  indent: string,
  synced?: (part: EntityPartIR, row: string, action: "insert" | "update") => string,
): string[] {
  const tables = childTables(agg, ctx, adapter.partRow);
  const batched = (rows: string, statement: (batch: string) => string): string[] => [
    `${indent}for (const __batch__0 of ${T.batches}(${rows})) {`,
    `${indent}  ${statement("__batch__0")}`,
    `${indent}}`,
  ];
  const keeps = keepsRowsBelow(agg);
  const compare = tables.flatMap(({ table, name, rowsExpr }) => {
    const [stored, owner] = [storedRows(name), table.storedOwner];
    const none = owner === undefined ? "isNew" : `${owner}.length === 0`;
    const read = adapter.stored(table, owner && `${owner}.map((r) => r.id)`);
    const key = table.kind === "refs" ? table.by : "id";
    const below = keeps && table.kind !== "refs";
    return [
      `${indent}const ${table.rows} = ${below ? `${BELOW}.${name}` : rowsExpr};`,
      `${indent}const ${stored} = ${below ? `${KEPT}?.rows?.${name} ?? ` : ""}${below ? `(${none} ? [] : ${read})` : `${none} ? [] : ${read}`};`,
      table.kind === "values"
        ? `${indent}const ${changesOf(name)} = ${T.changedLists}(${stored}, ${table.rows});`
        : `${indent}const ${changesOf(name)} = ${T.changes}(${stored}, ${table.rows}, (r) => r.${key}, (r) => r.${key});`,
    ];
  });
  const remove = [...tables].reverse().flatMap(({ table, name }) => {
    const ids =
      table.kind === "values"
        ? `${changesOf(name)}.replaced`
        : `${changesOf(name)}.removed.map((r) => r.${table.kind === "refs" ? table.by : "id"})`;
    return batched(ids, (batch) => adapter.remove(table, batch));
  });
  const write = tables.flatMap(({ table, name }) => {
    const { added, changed } = {
      added: `${changesOf(name)}.added`,
      changed: `${changesOf(name)}.changed`,
    };
    if (table.kind !== "part") return batched(added, (batch) => adapter.write(table, batch));
    return [
      ...batched(`[...${changed}, ...${added}]`, (batch) => adapter.write(table, batch)),
      ...(synced
        ? [
            `${indent}for (const r of ${added}) ${synced(table.place.part, "r", "insert")}`,
            `${indent}for (const r of ${changed}) ${synced(table.place.part, "r", "update")}`,
          ]
        : []),
    ];
  });
  if (tables.length === 0) return [];
  return [
    "",
    ...(keeps ? [`${indent}const ${BELOW} = ${ROWS_BELOW}(aggregate);`] : []),
    ...compare,
    ...remove,
    ...write,
    ...(keeps
      ? [`${indent}${T.keepSaved}(work, ${keptAs(agg, ctx)}, aggregate.id as string, ${BELOW});`]
      : []),
  ];
}
