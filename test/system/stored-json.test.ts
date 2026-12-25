// What a change to JSON-stored data (`shape: document` / `embedded`) records,
// fills or refuses (`src/system/stored-json.ts`).  That the statements do to
// stored rows what they say is the chain gate's
// (`test/e2e/migration-evolution.test.ts`).

import { describe, expect, it } from "vitest";
import type { StoredTypeShape } from "../../src/ir/types/migrations-ir.js";
import { EMPTY_CHAIN, type MigrationChain } from "../../src/system/migration-chain.js";
import { migrationStatus, recordPendingMigrations } from "../../src/system/migration-diff.js";
import { storedJsonChanges } from "../../src/system/stored-json.js";
import { buildLoomModel } from "../_helpers/ir.js";

const text: StoredTypeShape = { kind: "scalar", name: "string" };
const int: StoredTypeShape = { kind: "scalar", name: "int" };
type Field = { type: StoredTypeShape; optional?: true; default?: string };
const record = (fields: Record<string, Field>): StoredTypeShape => ({
  kind: "record",
  name: "R",
  fields: Object.entries(fields).map(([name, f]) => ({ name, ...f })),
});
const change = (before: StoredTypeShape, after: StoredTypeShape, sqlArray?: true) => {
  const at = { table: "t", column: "data", ...(sqlArray ? { sqlArray } : {}) };
  return storedJsonChanges([{ ...at, type: before }], [{ ...at, type: after }])[0];
};

describe("a change to a JSON column's shape", () => {
  it.each([
    ["nothing", record({ a: { type: text } })],
    ["an optional field", record({ a: { type: text }, b: { type: text, optional: true } })],
    ["a field made optional", record({ a: { type: text, optional: true } })],
  ])("%s asks nothing of the stored rows", (_name, after) => {
    expect(change(record({ a: { type: text } }), after)).toBeUndefined();
  });

  it("a default and a new list are laid under what a row has", () => {
    const after = record({
      a: { type: text },
      n: { type: int, default: "1" },
      xs: { type: { kind: "array", element: text } },
    });
    expect(change(record({ a: { type: text } }), after)).toMatchObject({
      violations: [],
      value: "jsonb_build_object('n', '1'::jsonb, 'xs', '[]'::jsonb) || data",
    });
  });

  it.each([
    [
      "a required field",
      record({ a: { type: text }, b: { type: text } }),
      ["data.b: added, and neither optional nor defaulted"],
      "jsonb_build_object('b', to_jsonb('…'::text)) || data",
    ],
    [
      "a rename",
      record({ b: { type: text } }),
      ["data.a: removed or renamed", "data.b: added in its place"],
      "(data - 'a') || jsonb_build_object('b', data->'a')",
    ],
    [
      "a retype",
      record({ a: { type: int } }),
      ["data.a: retyped from string to int"],
      "data || CASE WHEN coalesce(data->'a', 'null') = 'null' THEN '{}' ELSE jsonb_build_object('a', to_jsonb('…'::text)) END",
    ],
  ])("%s is a violation with the statement to complete", (_name, after, violations, value) => {
    expect(change(record({ a: { type: text } }), after)).toMatchObject({ violations, value });
  });

  it("an optional field made required is a violation", () => {
    const before = record({ a: { type: text, optional: true } });
    expect(change(before, record({ a: { type: text } }))?.violations).toEqual([
      "data.a: optional became required",
    ]);
  });

  it("a Postgres array of JSON values is rebuilt as an array", () => {
    const list = (element: StoredTypeShape): StoredTypeShape => ({ kind: "array", element });
    const after = record({ a: { type: text }, n: { type: int, default: "1" } });
    expect(change(list(record({ a: { type: text } })), list(after), true)?.value).toBe(
      "ARRAY(SELECT jsonb_build_object('n', '1'::jsonb) || e0.v FROM unnest(data) WITH ORDINALITY AS e0(v, n) ORDER BY e0.n)",
    );
  });
});

const model = (doc: string, one = "a: string", block = "", concrete = "One"): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Doc { ${doc}  create() { } }
    abstract aggregate Base { name: string }
    aggregate ${concrete} extends Base has crud { ${one} }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, shape: { Doc: document }, inheritanceUsing: { Base: sharedTable } }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: none  port: 4000 }
}
language Domain { term Doc { plural: Docs }  term Base { plural: Bases }  term One { plural: Ones }  term Uno { plural: Unos } }
${block}`;

describe("the refusals on a recorded chain", () => {
  /** Record `model("a: string")`, then `next`: its steps, or the refusal. */
  const evolve = async (next: string, allowDestructive = false): Promise<string[] | Error> => {
    const at = { name: "initial", now: "20260101000000" };
    const first = await buildLoomModel(model("a: string"));
    const chain = { entries: recordPendingMigrations(first, EMPTY_CHAIN, at) };
    const change = { name: "change", now: "20270101000000", allowDestructive };
    try {
      return recordPendingMigrations(await buildLoomModel(next), chain, change).flatMap((e) =>
        e.steps.map((s) => (s.op === "sqlExec" ? s.sql : s.op)),
      );
    } catch (err) {
      return err as Error;
    }
  };

  it("a document's new required field is refused until a `sql` step names the table", async () => {
    const doc = "a: string  b: string";
    expect(await evolve(model(doc))).toMatchObject({
      code: "loom.migration-stored-json",
      message: expect.stringContaining("c.docs data.b: added, and neither optional nor defaulted"),
    });
    const sql = "UPDATE c.docs SET data = data || '{}'";
    expect(await evolve(model(doc, "a: string", `migration "b" { sql "${sql}" }`))).toEqual([sql]);
    expect(await evolve(model(doc), true)).toEqual([]);
  });

  it("a document's declared rename moves its key", async () => {
    expect(await evolve(model("z: string", "a: string", 'migration "z" { Doc.a -> z }'))).toEqual([
      "UPDATE c.docs SET data = (data - 'a') || jsonb_build_object('z', data->'a') WHERE data IS NOT NULL;",
    ]);
  });

  it("a subtype's new required field asks for its rows' value", async () => {
    const one = "a: string  b: string";
    expect(await evolve(model("a: string", one))).toMatchObject({
      code: "loom.migration-shared-table-rows",
      message: expect.stringContaining("One: c.bases.b is required now"),
    });
    const filled = await evolve(model("a: string", one, 'migration "b" { One.b := "x" }'));
    expect(filled).toEqual(["addColumn", "alterColumnDefault"]);
    expect(await evolve(model("a: string", 'a: string  b: string = "x"'))).toEqual(["addColumn"]);
  });

  it("a subtype gone from the model is refused until its rows are renamed or deleted", async () => {
    const uno = (block = "") => model("a: string", "a: string", block, "Uno");
    expect(await evolve(uno())).toMatchObject({
      code: "loom.migration-shared-table-rows",
      message: expect.stringContaining("One: its rows in c.bases (kind = 'One')"),
    });
    expect(await evolve(uno('migration "u" { One -> Uno }'))).toEqual([
      `UPDATE "c"."bases" SET "kind" = 'Uno' WHERE "kind" = 'One'`,
    ]);
    const drop = "DELETE FROM c.bases WHERE kind = 'One'";
    expect(await evolve(uno(`migration "d" { sql "${drop}" }`))).toEqual([drop]);
  });
});

describe("a chain recorded before its snapshots held these shapes", () => {
  it("is up to date for `generate`, and takes them with the next `migrate add`", async () => {
    const loom = await buildLoomModel(model("a: string?"));
    const at = { name: "initial", now: "20260101000000" };
    const entries = recordPendingMigrations(loom, EMPTY_CHAIN, at);
    const old: MigrationChain = {
      entries: entries.map((e) => {
        const { storedJson: _json, ...schema } = e.schema;
        const tables = schema.tables.map((t) => {
          const { concretes: _c, ...stamp } = t.inheritance ?? {
            strategy: "sharedTable",
            base: "",
          };
          return t.inheritance ? { ...t, inheritance: stamp } : t;
        });
        return { ...e, schema: { ...schema, tables } };
      }),
    };
    expect(migrationStatus(loom, old).modules.map((m) => m.unrecordedSteps)).toEqual(
      migrationStatus(loom, old).modules.map(() => 0),
    );
    const next = recordPendingMigrations(loom, old, { name: "shapes", now: "20270101000000" });
    expect(next.map((e) => e.steps)).toEqual([[]]);
    expect(next[0]!.schema.storedJson?.map((j) => j.column)).toEqual(["data"]);
    const settled = { entries: [...old.entries, ...next] };
    expect(
      recordPendingMigrations(loom, settled, { name: "again", now: "20270102000000" }),
    ).toEqual([]);
  });
});
