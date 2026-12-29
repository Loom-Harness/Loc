// The rows a relational save writes besides the root's, for both node adapters.
//
// Every table an aggregate owns below its root (its parts at any depth, the value-object lists
// of the root and of the parts, the reference lists) is one flat list of rows in the save, so a
// save sends a number of statements that depends on the tables and never on the rows.  Each list
// is compared with the stored rows, read after the root is written: the root's row is locked
// from there to the commit, so nothing changes them in between.  Only the difference is written.
//
// Removed rows go first, descendants before their parents; then the added and changed ones,
// parents before their descendants.

import type {
  AssociationIR,
  BoundedContextIR,
  ContainmentIR,
  EnrichedAggregateIR,
  EntityPartIR,
} from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../../ir/util/value-collections.js";
import { upperFirst } from "../../util/naming.js";
import { jsGlobal } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { associationsOf } from "./repository-associations-builder.js";
import { projectValueEntries } from "./repository-save-builder.js";
import { childTenantEntry } from "./row-tenant.js";
import { T } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** One table below the root. */
export type ChildTable = { readonly rows: string; readonly storedOwner?: string } & (
  | { readonly kind: "part"; readonly part: EntityPartIR }
  | { readonly kind: "values"; readonly list: ValueCollectionIR }
  | { readonly kind: "refs"; readonly assoc: AssociationIR; readonly by: string }
);

/** How an adapter reads and writes one table.  A read answers an awaited expression, a write a
 *  statement; `rows` and `ids` name a local of the generated code. */
export interface ChildTableWrites {
  /** The part's row over the instance `varExpr`; `parentId` where the place in the tree gives it. */
  partRow(part: EntityPartIR, varExpr: string, parentId?: string): string;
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
    containment: ContainmentIR,
    owner: { expr: string; stored?: string },
    over: (rows: string, flat: boolean) => string,
  ): Entry[] => {
    const part = agg.parts.find((p) => p.name === containment.partName);
    if (!part) return [];
    const at = `__${N.stem(part.name)}__${instances++}`;
    const held = `${owner.expr}.${N.prop(containment.name)}`;
    const items = containment.collection ? held : `(${held} ? [${held}] : [])`;
    const parentId = owner.stored === undefined ? undefined : `${owner.expr}.id as string`;
    const name = N.stem(part.name);
    const stored = storedRows(name);
    const inEach = (rows: string, flat: boolean): string =>
      over(`${items}.${flat ? "flatMap" : "map"}((${at}) => ${rows})`, true);
    return [
      {
        table: { kind: "part", part, rows: rowsOf(name), storedOwner: owner.stored },
        name,
        rowsExpr: inEach(`(${partRow(part, at, parentId)})`, false),
      },
      ...valueCollectionsFor(part).map((list): Entry => {
        const rows = listRows(
          agg,
          { list, items: `${at}.${N.prop(list.fieldName)}`, owner: `${at}.id` },
          ctx,
        );
        return {
          table: { kind: "values", list, rows: rowsOf(list.tableConst), storedOwner: stored },
          name: list.tableConst,
          rowsExpr: inEach(rows, true),
        };
      }),
      ...part.contains.flatMap((nested) => partTables(nested, { expr: at, stored }, inEach)),
    ];
  };
  return [
    ...agg.contains.flatMap((c) => partTables(c, { expr: "aggregate" }, (rows) => rows)),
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

// The locals of the save, settled by `spellLocals`.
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
  const compare = tables.flatMap(({ table, name, rowsExpr }) => {
    const [stored, owner] = [storedRows(name), table.storedOwner];
    const none = owner === undefined ? "isNew" : `${owner}.length === 0`;
    const read = adapter.stored(table, owner && `${owner}.map((r) => r.id)`);
    const key = table.kind === "refs" ? table.by : "id";
    return [
      `${indent}const ${table.rows} = ${rowsExpr};`,
      `${indent}const ${stored} = ${none} ? [] : ${read};`,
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
            `${indent}for (const r of ${added}) ${synced(table.part, "r", "insert")}`,
            `${indent}for (const r of ${changed}) ${synced(table.part, "r", "update")}`,
          ]
        : []),
    ];
  });
  return tables.length === 0 ? [] : ["", ...compare, ...remove, ...write];
}
