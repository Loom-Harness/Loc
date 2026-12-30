// The columns the two node mappings declare are the columns the migration
// creates.
//
// `storedColumns` (`src/ir/plan/stored-columns.ts`) answers which columns a
// field occupies, and the migration builder, the Drizzle schema and the MikroORM
// entities render it.  This census reads their OUTPUT, so it also holds what
// each of them adds to the list: keys, tenant columns, the lineage siblings,
// a subtype's columns made nullable.  A difference is a query of a column that
// does not exist, or an absent value the database refuses.
//
// The models are every corpus fixture that lowers on node, plus the shapes below
// that none of them has.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../src/generator/_imports/symbol.js";
import { renderMikroEntities } from "../../src/generator/typescript/emit/mikroorm-entities.js";
import { renderSchema } from "../../src/generator/typescript/emit/schema.js";
import { eventLogTable } from "../../src/ir/plan/index.js";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import type { EnrichedBoundedContextIR, EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { valueColumn, withColumnNaming } from "../../src/ir/util/column-name.js";
import { tableNameFor } from "../../src/util/storage-names.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { buildLoomModel } from "../_helpers/index.js";
import { schemaFromModule } from "../_helpers/live-schema.js";

/** Column → nullable. */
type Columns = Record<string, boolean>;
type Tables = Record<string, Columns>;

const systemTables = systemTablesOf({ name: "d", platform: "node" });

function drizzleTables(text: string): Tables {
  const out: Tables = {};
  let columns: Columns | undefined;
  for (const line of text.split("\n")) {
    const table = /^export const \w+ = [\w.]+\("([^"]+)", \{$/.exec(line);
    if (table) columns = out[table[1]!] = {};
    else if (/^\}/.test(line)) columns = undefined;
    const column = /^ {2}\w+: \w+\("([^"]+)"/.exec(line);
    if (columns && column) columns[column[1]!] = !/\.(notNull|primaryKey)\(\)/.test(line);
  }
  return out;
}

/** MikroORM's `UnderscoreNamingStrategy.propertyToColumnName`. */
const mikroName = (prop: string) => prop.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();

function mikroTables(text: string): Tables {
  const out: Tables = {};
  const tableOf = new Map<string, string>();
  for (const [, body] of text.matchAll(/new EntitySchema<[^(]*>\(\{\n([\s\S]*?)\n\}\);/g)) {
    const cls = /^ {2}class: (\w+),/m.exec(body!)![1]!;
    const root = /^ {2}extends: (\w+),/m.exec(body!)?.[1];
    const table = root ? tableOf.get(root)! : /^ {2}tableName: "([^"]+)"/m.exec(body!)![1]!;
    tableOf.set(cls, table);
    const columns = out[table] ?? {};
    out[table] = columns;
    for (const [, prop, spec] of body!.matchAll(/^ {4}(\w+): (\{ type: .*),$/gm)) {
      // A list read off its child table is no column.
      if (/formula: /.test(spec!)) continue;
      const column = /fieldName: "([^"]+)"/.exec(spec!)?.[1] ?? mikroName(prop!);
      columns[column] = /nullable: true/.test(spec!);
    }
  }
  return out;
}

/** The entities of `ctx`; none where MikroORM refuses a read scope of the model. */
function entitiesOf(ctx: EnrichedBoundedContextIR): string {
  try {
    return spellMarkers(renderMikroEntities(ctx.aggregates, ctx, undefined, { systemTables }));
  } catch (e) {
    if (/^mikroorm: unsupported/.test((e as Error).message)) return "";
    throw e;
  }
}

/** What the migration creates for the aggregates, runs and folds of `loom`, and
 *  what `declared` answers for them where the two differ. */
function differences(
  loom: EnrichedLoomModel,
  only?: string,
): {
  compared: Record<string, number>;
  at: string[];
} {
  const at: string[] = [];
  const compared: Record<string, number> = { drizzle: 0, mikroorm: 0 };
  for (const module of loom.systems.flatMap((s) => s.subdomains)) {
    const created: Tables = {};
    for (const t of schemaFromModule(module).tables) {
      // A list's stand-in column is never created.
      const columns = t.columns.filter((c) => c.valueArrayChildTable === undefined);
      created[t.name] = Object.fromEntries(columns.map((c) => [c.name, c.nullable]));
    }
    // An event stream holds no column per field, and MikroORM refuses a
    // tenant-owned one (`loom.target-unsupported`).
    for (const ctx of module.contexts) delete created[eventLogTable(ctx.name)];
    // `shape: embedded` keeps its parts in one json column each.  The migration
    // admits NULL there, because Ecto writes an empty list so; node never does.
    const parts = new Map(
      module.contexts.flatMap((c) =>
        c.aggregates
          .filter((agg) => agg.savingShape === "embedded")
          .map((agg) => [
            tableNameFor(agg.name),
            new Set(agg.contains.map((p) => valueColumn(p.name))),
          ]),
      ),
    );
    for (const ctx of module.contexts) {
      const mapped = withColumnNaming("reference-id", () => ({
        drizzle: drizzleTables(
          spellMarkers(
            renderSchema(ctx, { systemTables, ownEnum: () => true, enumModule: () => "" }),
          ),
        ),
        mikroorm: mikroTables(entitiesOf(ctx)),
      }));
      for (const [orm, tables] of Object.entries(mapped)) {
        for (const [table, columns] of Object.entries(tables)) {
          if (!created[table] || (only && table !== only)) continue;
          compared[orm]! += 1;
          const names = new Set([...Object.keys(created[table]!), ...Object.keys(columns)]);
          for (const name of names) {
            const [db, map] = [created[table]![name], columns[name]];
            if (db === map || (parts.get(table)?.has(name) && db && map === false)) continue;
            const say = (n: boolean | undefined) =>
              n === undefined ? "absent" : n ? "nullable" : "required";
            at.push(`${table}.${name}: ${say(db)} in the migration, ${say(map)} in ${orm}`);
          }
        }
      }
    }
  }
  return { compared, at };
}

const MODEL = `
system Stored {
  subdomain S {
    context C has handlers {
      enum Kind { small, large }
      valueObject Rate { percent: decimal  kind: Kind }
      valueObject Line { label: string  rate: Rate?  line2Text: string? }
      aggregate Item has crud { name: string }
      aggregate Order has crud {
        isURLSafe: bool
        line2Text: string?
        rate: Rate
        spare: Rate?
        lines: Line[]
        items: Item id[]
        first: Item id?
        contains notes: Note[]
        entity Note { text: string  item: Item id  rate: Rate? }
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 4000 }
}
language Domain {
  term Item { plural: Items }
  term Order { plural: Orders }
  term Note { plural: Notes }
  term Line { plural: Lines }
}
`;

describe("stored columns", () => {
  it("an optional value object in a list, and names a naming strategy breaks elsewhere", async () => {
    const { compared, at } = differences(await buildLoomModel(MODEL));
    expect(at).toEqual([]);
    // Item, Order, its list, its part and its join table.
    expect(compared).toEqual({ drizzle: 5, mikroorm: 5 });
  });

  it("every corpus model maps the columns its migration creates", async () => {
    const dir = "test/fixtures/corpus";
    const at: string[] = [];
    const compared = { drizzle: 0, mikroorm: 0 };
    for (const f of readdirSync(join(REPO_ROOT, dir)).filter((n) => n.endsWith(".ddd"))) {
      const source = dddSourceOf(join(dir, f)).replaceAll("__FRAMEWORK__", "react");
      const found = differences(await buildLoomModel(source));
      compared.drizzle += found.compared.drizzle!;
      compared.mikroorm += found.compared.mikroorm!;
      at.push(...found.at.map((d) => `${f}: ${d}`));
    }
    expect(at).toEqual([]);
    expectReach("tables of the Drizzle schemas", compared.drizzle, 1001);
    expectReach("tables of the MikroORM entities", compared.mikroorm, 1001);
  }, 1_200_000);
});
