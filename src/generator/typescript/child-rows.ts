// The rows a relational save writes besides the root's, for both node adapters.
//
// Every table an aggregate owns below its root (its parts at any depth, the value-object lists
// of the root and of the parts, the reference lists) is one flat list of rows in the save, so a
// save sends a number of statements that depends on the tables and never on the rows.  Each list
// is compared with the rows as this request loaded them, or last stored them, and only the
// difference is written: what the request changed.  So a part that another request added since is
// left alone, and no table is read (`rowsBefore` in `kit/node/platform/gate.ts`).
//
// All of them come from one function of the store module, `rowsBelow`.  Two things have no key
// to tell one request's row from another's, and there the last save wins:
//
//   - a list of value objects that changed is replaced whole;
//   - a part its owner holds one of, where it changed, takes the place of whatever that owner
//     holds by now, which is read after the root is written: the root's row is locked from there
//     to the commit.  With a version nobody has replaced it.
//
// A part that another request deleted since stays deleted, as a row does: a save that changed it,
// or added something below it, is refused (`builtOn`).  A root with a version needs no such
// look: nobody has saved it since.
//
// Removed rows go first, descendants before their parents; then the added and changed ones,
// parents before their descendants.

import { savesByVersion } from "../../ir/enrich/version-check.js";
import { sharedColumnMayBeEmpty } from "../../ir/plan/tenant-tables.js";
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
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { jsGlobal } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { type PartPlace, placesBelow, rowOwner } from "./part-rows.js";
import { domainClassType } from "./render-module-expr.js";
import { associationsOf } from "./repository-associations-builder.js";
import { projectValueEntries } from "./repository-save-builder.js";
import { childTenantEntry } from "./row-tenant.js";
import { goneThrow } from "./stored-row.js";
import { T } from "./ts-symbols.js";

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
  /** How many of the parts with `ids` are stored. */
  held(table: ChildTable, ids: string): string;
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

/** Whether `agg`, stored relationally, has rows in tables below its root. */
export const hasRowsBelow = (agg: EnrichedAggregateIR): boolean =>
  !agg.isAbstract &&
  !agg.builtin &&
  (agg.contains.length > 0 ||
    associationsOf(agg).length > 0 ||
    valueCollectionsFor(agg).length > 0);

/** Whether a load of `agg` may take its parts and lists from an earlier load of the transaction
 *  (`kit/node/platform/kept-rows.ts`).  Reference lists do not count: deleting a target takes
 *  its row away without touching the root. */
export const keepsRowsBelow = (agg: AggregateIR): boolean =>
  !agg.isAbstract &&
  !agg.builtin &&
  (agg.contains.length > 0 || valueCollectionsFor(agg).length > 0);

export const ROWS_BELOW = "rowsBelow";

/** What the rows are kept under: two contexts may have an aggregate of one name and ids that
 *  meet. */
const keptAs = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): string =>
  JSON.stringify(`${ctx.name}.${agg.name}`);

/** The function of the store module that lists the rows a save of `agg` writes below its root. */
export function rowsBelowFunction(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  partRow: ChildTableWrites["partRow"],
): string[] {
  if (!hasRowsBelow(agg)) return [];
  return [
    `/** The rows below the root of an aggregate, as a save writes them. */`,
    `const ${ROWS_BELOW} = (aggregate: ${domainClassType(agg)}) => ({`,
    ...childTables(agg, ctx, partRow).map(({ name, rowsExpr }) => `  ${name}: ${rowsExpr},`),
    `});`,
    "",
  ];
}

/** The line of a by-id load that asks what is kept of its row, into the local `KEPT_BELOW`. */
export const keptBelowLine = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: Readonly<Record<"indent" | "work" | "version", string>>,
): string =>
  `${at.indent}const ${KEPT_BELOW} = ${T.keptBelow}<${ROWS_BELOW_TYPE}>(${at.work}, ${keptAs(agg, ctx)}, id as string, ${at.version});`;

export const KEPT_BELOW = "__kept__0";

/** The line of a by-id load that keeps the rows below the aggregate `read`, which no body has
 *  seen yet.  `version` is the one its root was read at. */
export const keepLoadedLine = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: Readonly<Record<"indent" | "work" | "version" | "read", string>>,
): string =>
  `${at.indent}${T.keepLoaded}(${at.work}, ${keptAs(agg, ctx)}, id as string, ${at.version}, ${KEPT_BELOW}, () => ${ROWS_BELOW}(${at.read}));`;

/** The version of the root a load has in `row`, where it has one (`kept-rows.ts`).  In a
 *  shared table the column of a subtype is NULL on its siblings' rows alone. */
export function loadedVersion(
  agg: AggregateIR,
  ctx: Pick<BoundedContextIR, "aggregates">,
  row: string,
): string {
  if (!savesByVersion(agg)) return "undefined";
  const filled = sharedColumnMayBeEmpty(agg, ctx.aggregates, ROW_VERSION_FIELD) ? "!" : "";
  return `${row}.${ROW_VERSION_FIELD}${filled}`;
}

/** The UPDATE of a root, as an adapter spells it. */
export interface RootUpdate {
  /** The local that takes the answer. */
  readonly local: string;
  /** The statement, awaited. */
  readonly statement: string;
  /** Whether the answer says that no row matched. */
  readonly matchedNone: string;
}

export const rootUpdateLine = (indent: string, { local, statement }: RootUpdate): string =>
  `${indent}const ${local} = ${statement};`;

// The locals of the save, settled by `spellLocals`.
const BEFORE = "__before__0";
const BELOW = "__rows__0";
const rowsOf = (name: string): string => `__${name}Rows__0`;
const storedRows = (name: string): string => `__stored${upperFirst(name)}Rows__0`;
const changesOf = (name: string): string => `__${name}Changes__0`;

/** Writes what differs from the rows before, table by table, where `isNew` is in scope and the
 *  root is written, at `version` where it has one.  `synced` is a line for each part row that is written (`--trace`). */
export function childTableWrites(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  adapter: ChildTableWrites,
  indent: string,
  version: string | undefined,
  synced?: (part: EntityPartIR, row: string, action: "insert" | "update") => string,
): string[] {
  const tables = childTables(agg, ctx, adapter.partRow);
  const batched = (rows: string, statement: (batch: string) => string): string[] => [
    `${indent}for (const __batch__0 of ${T.batches}(${rows})) {`,
    `${indent}  ${statement("__batch__0")}`,
    `${indent}}`,
  ];
  const compare = tables.flatMap(({ table, name }) => {
    const [stored, owner] = [storedRows(name), table.storedOwner];
    const owners = owner && `${owner}.map((r) => r.id)`;
    const before = `${BEFORE}?.${name}`;
    const none = owner === undefined ? "isNew" : `${owner}.length === 0`;
    const key = table.kind === "refs" ? table.by : "id";
    const storedOwners = owners ?? "isNew ? [] : [aggregate.id as string]";
    const all = `${none} ? [] : ${adapter.stored(table, owners)}`;
    const one =
      !savesByVersion(agg) && table.kind === "part" && !table.place.containment.collection
        ? { ownerOf: rowOwner(table.place, "r"), changed: `__${name}Owners__0` }
        : undefined;
    return [
      `${indent}const ${table.rows} = ${BELOW}.${name};`,
      ...(one === undefined
        ? [`${indent}const ${stored} = ${before} ?? (${all});`]
        : [
            `${indent}const ${one.changed} = ${BEFORE} && ${T.changedOwners}(${BEFORE}.${name}, ${table.rows}, (r) => ${one.ownerOf}, ${storedOwners});`,
            `${indent}const ${stored} = ${BEFORE} && ${one.changed} ? [...${BEFORE}.${name}.filter((r) => !${one.changed}.includes(${one.ownerOf})), ...(${one.changed}.length === 0 ? [] : ${adapter.stored(table, one.changed)})] : ${all};`,
          ]),
      table.kind === "values"
        ? `${indent}const ${changesOf(name)} = ${T.changedLists}(${stored}, ${table.rows}, ${storedOwners});`
        : `${indent}const ${changesOf(name)} = ${T.changes}(${stored}, ${table.rows}, (r) => r.${key}, (r) => r.${key});`,
    ];
  });
  const partsStillThere = savesByVersion(agg)
    ? []
    : tables.flatMap(({ table, name }) => {
        if (table.kind !== "part") return [];
        const owners = tables.flatMap((below) => {
          if (below.table.storedOwner !== storedRows(name)) return [];
          const owner =
            below.table.kind === "part" ? rowOwner(below.table.place, "r") : "r.parentId";
          return [`...${changesOf(below.name)}.added.map((r) => ${owner})`];
        });
        const ids = `${T.builtOn}(${BEFORE}?.${name}, ${table.rows}, [${owners.join(", ")}])`;
        return batched(
          ids,
          (batch) =>
            `if (${adapter.held(table, batch)} < ${batch}.length) ${goneThrow(agg, ctx, `${table.place.part.name} of ${agg.name}`, "aggregate.id as string")}`,
        );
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
    `${indent}const ${BELOW} = ${ROWS_BELOW}(aggregate);`,
    `${indent}const ${BEFORE} = ${T.rowsBefore}<typeof ${BELOW}>(aggregate);`,
    ...compare,
    ...partsStillThere,
    ...remove,
    ...write,
    `${indent}${T.belowStored}(aggregate, ${ROWS_BELOW});`,
    ...(keepsRowsBelow(agg)
      ? [
          `${indent}${T.keepSaved}(work, ${keptAs(agg, ctx)}, aggregate.id as string, ${version ?? "undefined"}, ${BELOW});`,
        ]
      : []),
  ];
}
