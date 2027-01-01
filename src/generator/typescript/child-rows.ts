// What a save writes besides the plain fields of the root, for both node adapters.
//
// Every table an aggregate owns below its root (its parts at any depth, the value-object lists
// of the root and of the parts, the reference lists) is one flat list of rows in the save, so a
// save sends a number of statements that depends on the tables and never on the rows.  Each list
// is compared with what the aggregate held when it was loaded, and only the difference is
// written.  That is what the tables hold, or the save is refused: see
// `kit/node/platform/kept-rows.ts`.
//
// One function of the store module, `rowsBelow`, lists all of it, and with it the lists the
// root's own row holds: a scalar list, and every part and list of an aggregate stored
// `embedded` or as a `document`.
//
// Removed rows go first, descendants before their parents; then the added and changed ones,
// parents before their descendants.

import { rowVersionGuarded } from "../../ir/enrich/version-check.js";
import { isList, listMembers, plainFieldGroups } from "../../ir/plan/list-judged.js";
import type {
  AggregateIR,
  AssociationIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EntityPartIR,
  FieldIR,
} from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../ir/util/ref-collection.js";
import {
  isValueCollectionType,
  type ValueCollectionIR,
  valueCollectionsFor,
} from "../../ir/util/value-collections.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { jsGlobal } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { type PartPlace, placesBelow } from "./part-rows.js";
import { domainClassType } from "./render-module-expr.js";
import { associationsOf } from "./repository-associations-builder.js";
import {
  projectFieldEntries,
  projectValueEntries,
  provColumnEntries,
} from "./repository-save-builder.js";
import { childTenantEntry } from "./row-tenant.js";
import { T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** One table below the root. */
export type ChildTable = {
  readonly rows: string;
} /** The rows of one `contains` clause: a part with several has an entry for each. */ & (
  | { readonly kind: "part"; readonly place: PartPlace }
  | { readonly kind: "values"; readonly list: ValueCollectionIR }
  | { readonly kind: "refs"; readonly assoc: AssociationIR; readonly by: string }
);

/** How an adapter writes one table, as statements; `rows` and `ids` name a local of the
 *  generated code. */
export interface ChildTableWrites {
  /** The row of a part at `place` over the instance `varExpr`, whose owner's id is `ownerId`. */
  partRow(place: PartPlace, varExpr: string, ownerId: string): string;
  /** Deletes by the key the ids are of: a part's or a target's id, a list's owner. */
  remove(table: ChildTable, ids: string): string;
  write(table: ChildTable, rows: string): string;
  /** An awaited expression: the version the stored root has now. */
  readonly version: string;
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
    owner: string,
    over: (rows: string, flat: boolean) => string,
  ): Entry[] => {
    const { part, containment } = place;
    const at = `__${N.stem(part.name)}__${instances++}`;
    const held = `${owner}.${N.prop(containment.name)}`;
    const items = containment.collection ? held : `(${held} ? [${held}] : [])`;
    const name = partRowsName(place);
    const inEach = (rows: string, flat: boolean): string =>
      over(`${items}.${flat ? "flatMap" : "map"}((${at}) => ${rows})`, true);
    return [
      {
        table: { kind: "part", place, rows: rowsOf(name) },
        name,
        rowsExpr: inEach(`(${partRow(place, at, `${owner}.id as string`)})`, false),
      },
      ...valueCollectionsFor(part).map((list): Entry => {
        const rows = listRows(
          agg,
          { list, items: `${at}.${N.prop(list.fieldName)}`, owner: `${at}.id` },
          ctx,
        );
        const listName = listRowsName(list, place);
        return {
          table: { kind: "values", list, rows: rowsOf(listName) },
          name: listName,
          rowsExpr: inEach(rows, true),
        };
      }),
      ...placesBelow(agg, ctx, place).flatMap((nested) => partTables(nested, at, inEach)),
    ];
  };
  return [
    ...placesBelow(agg, ctx).flatMap((place) => partTables(place, "aggregate", (rows) => rows)),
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

/** Whether a load of `agg`, stored relationally, keeps the rows below its root for the next
 *  one: it has a part or a list of value objects, each in a table of its own. */
export const keepsRowsBelow = (agg: AggregateIR): boolean =>
  !agg.isAbstract &&
  !agg.builtin &&
  (agg.contains.length > 0 || valueCollectionsFor(agg).length > 0);

/** The scalar lists of `agg`, which its own row holds in every saving shape. */
const scalarLists = (agg: AggregateIR): string[] =>
  agg.fields
    .filter((f) => isList(f.type) && !isRefCollectionType(f.type) && !isValueCollectionType(f.type))
    .map((f) => f.name);

/** Whether `agg` has a part or a list, so that a save compares it with what was loaded.  The
 *  version of a stream does that for an event-sourced one. */
export const savesAsRead = (agg: AggregateIR): boolean =>
  !agg.isAbstract && !agg.builtin && agg.persistedAs !== "eventLog" && listMembers(agg).length > 0;

const ROWS_BELOW = "rowsBelow";
const PLAIN_FIELDS = "plainFields";

/** What the rows are kept under: two contexts may have an aggregate of one name and ids that
 *  meet. */
export const keptAs = (agg: AggregateIR, ctx: BoundedContextIR): string =>
  JSON.stringify(`${ctx.name}.${agg.name}`);

/** The function of the store module that lists what a save of `agg`, stored relationally,
 *  writes beside its plain fields. */
export function rowsBelowFunction(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  partRow: ChildTableWrites["partRow"],
): string[] {
  if (!savesAsRead(agg)) return [];
  return [
    `/** The rows below the root of an aggregate, as a save writes them${scalarLists(agg).length > 0 ? ", and the lists its own row holds" : ""}. */`,
    `const ${ROWS_BELOW} = (aggregate: ${domainClassType(agg)}) => ({`,
    ...childTables(agg, ctx, partRow).map(({ name, rowsExpr }) => `  ${name}: ${rowsExpr},`),
    ...scalarLists(agg).map((name) => `  ${name}: aggregate.${N.prop(name)},`),
    `});`,
    "",
    ...plainFieldsFunction(agg, ctx),
  ];
}

/** The same of an aggregate whose row holds all of it.  `entry` is what the row stores for one
 *  of its members, over the lines `before`. */
export function listsInRowFunction(
  agg: EnrichedAggregateIR,
  entry: (member: string) => string,
  before: readonly string[] = [],
): string[] {
  if (!savesAsRead(agg)) return [];
  const members = listMembers(agg).map((member) => `  ${member}: ${entry(member)},`);
  const over = `const ${ROWS_BELOW} = (aggregate: ${domainClassType(agg)}) =>`;
  return [
    `/** The parts and lists of an aggregate, as its row holds them. */`,
    ...(before.length === 0
      ? [`${over} ({`, ...members, `});`]
      : [
          `${over} {`,
          ...before.map((l) => `  ${l}`),
          `  return {`,
          ...members.map((l) => `  ${l}`),
          `  };`,
          `};`,
        ]),
    "",
  ];
}

/** The function of the store module that lists the plain fields of `agg` by their columns, those
 *  an invariant ties together as one.  `columns` is what the row stores of one field, as the
 *  members of an object. */
export function plainFieldsFunction(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  columns: (field: FieldIR) => string = (f) =>
    [...projectFieldEntries(f, "aggregate", ctx), ...provColumnEntries([f], "aggregate")]
      .map((e) => `${e.fieldName}: ${e.expr}`)
      .join(", "),
): string[] {
  if (!savesAsRead(agg)) return [];
  const groups = plainFieldGroups(agg, rowVersionGuarded(agg) ? [ROW_VERSION_FIELD] : []);
  return [
    `/** The plain fields of an aggregate, as its row stores them. */`,
    `const ${PLAIN_FIELDS} = (${groups.length > 0 ? "aggregate" : "_aggregate"}: ${domainClassType(agg)}) => [`,
    ...groups.map((fields) => `  { ${fields.map(columns).join(", ")} },`),
    `];`,
    "",
  ];
}

/** `instance`, which a load on `work` made of a row with this `xmin`, with what it holds noted
 *  for the save. */
export const asRead = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  instance: string,
  at: Readonly<Record<"work" | "xmin", string>>,
): string =>
  savesAsRead(agg)
    ? `${T.asRead}(${at.work}, ${keptAs(agg, ctx)}, ${instance}, ${at.xmin}, ${ROWS_BELOW}, ${PLAIN_FIELDS})`
    : instance;

/** The line of a by-id load that asks what is kept of its row, into the local `KEPT_BELOW`. */
export const keptBelowLine = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: Readonly<Record<"indent" | "work" | "xmin", string>>,
): string =>
  `${at.indent}const ${KEPT_BELOW} = ${T.keptBelow}<${ROWS_BELOW_TYPE}>(${at.work}, ${keptAs(agg, ctx)}, id as string, ${at.xmin});`;

export const KEPT_BELOW = "__kept__0";

/** The line of a by-id load that keeps the rows below the aggregate `read` (`asRead`), which no
 *  body has seen yet.  `xmin` is the version its root was read with. */
export const keepLoadedLine = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: Readonly<Record<"indent" | "work" | "xmin" | "read", string>>,
): string =>
  `${at.indent}${T.keepLoaded}(${at.work}, ${keptAs(agg, ctx)}, id as string, ${at.xmin}, ${KEPT_BELOW}, ${at.read});`;

/** How an adapter spells the UPDATE of a root. */
export interface RootUpdate {
  /** The local that takes the answer. */
  readonly local: string;
  /** The statement, awaited.  `asRead` names the version it asks the root for, where that is
   *  not `undefined`, and what it may write of the plain fields where it asks for none. */
  statement(asRead?: { readonly xmin: string; readonly plain: string }): string;
  /** How many rows an answer says it changed. */
  count(answer: string): string;
  /** Lines that go before the statement where it writes the plain fields alone. */
  readonly before?: readonly string[];
}

/** The UPDATE of the root of `aggregate`, and the expression that says how many rows it
 *  changed. */
export function rootUpdate(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  indent: string,
  { local, statement, count, before = [] }: RootUpdate,
): { readonly lines: string[]; readonly updated: string } {
  if (!savesAsRead(agg))
    return { lines: [`${indent}const ${local} = ${statement()};`], updated: count(local) };
  const call = `${ROOT} = await ${T.updateRoot}(work, ${keptAs(agg, ctx)}, aggregate, ${BELOW}, ${FIELDS}, async (xmin, plain) =>`;
  const counted = count(`(${statement({ xmin: "xmin", plain: "plain" })})`);
  return {
    lines:
      before.length === 0
        ? [`${indent}${call} ${counted});`]
        : [
            `${indent}${call} {`,
            ...before.map((l) => `${indent}  ${l}`),
            `${indent}  return ${counted};`,
            `${indent}});`,
          ],
    updated: `${ROOT}.updated`,
  };
}

/** What an UPDATE sets: `row`, or what of it a write of the `plain` fields may. */
export const plainSet = (
  agg: EnrichedAggregateIR,
  row: string,
  plain: string | undefined,
): string =>
  plain === undefined
    ? row
    : `${T.setOf}(${row}, ${plain}${rowVersionGuarded(agg) ? `, ${JSON.stringify(ROW_VERSION_FIELD)}` : ""})`;

/** The locals `rootUpdate` and the writes below the root use, declared before the root is
 *  written. */
export const rootLocals = (agg: EnrichedAggregateIR, indent: string): string[] =>
  savesAsRead(agg)
    ? [
        `${indent}const ${BELOW} = ${ROWS_BELOW}(aggregate);`,
        `${indent}const ${FIELDS} = ${PLAIN_FIELDS}(aggregate);`,
        `${indent}let ${ROOT}: ${TT.UpdatedRoot}<typeof ${BELOW}> | undefined;`,
      ]
    : [];

/** The line that ends a save: what was stored is what the next one compares with.  `version`
 *  is an awaited expression: the version the stored root has now. */
export const keepSavedLine = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  indent: string,
  version: string,
): string[] =>
  savesAsRead(agg)
    ? [
        `${indent}await ${T.keepSaved}(work, ${keptAs(agg, ctx)}, aggregate, ${BELOW}, ${FIELDS}, async () => ${version});`,
      ]
    : [];

// The locals of the save, settled by `spellLocals`.
const ROOT = "__stored__0";
const BELOW = "__rows__0";
const FIELDS = "__fields__0";
const rowsOf = (name: string): string => `__${name}Rows__0`;
const changesOf = (name: string): string => `__${name}Changes__0`;

/** Writes what differs from the rows the aggregate was loaded with, table by table, once the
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
  const compare = tables.flatMap(({ table, name }) => {
    const key = table.kind === "refs" ? table.by : "id";
    const was = `${ROOT}?.was.${name} ?? []`;
    return [
      `${indent}const ${table.rows} = ${BELOW}.${name};`,
      table.kind === "values"
        ? `${indent}const ${changesOf(name)} = ${T.changedLists}(${was}, ${table.rows});`
        : `${indent}const ${changesOf(name)} = ${T.changes}(${was}, ${table.rows}, (r) => r.${key}, (r) => r.${key});`,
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
  return [
    ...(tables.length === 0 ? [] : ["", ...compare, ...remove, ...write]),
    ...keepSavedLine(agg, ctx, indent, adapter.version),
  ];
}
