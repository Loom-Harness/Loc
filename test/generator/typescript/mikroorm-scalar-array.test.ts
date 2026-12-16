// node/MikroORM adapter — a root SCALAR/ENUM collection field
// (`tags: string[]`, `kinds: Status[]`) now has a column arm, mirroring
// drizzle's native Postgres array column (M-T6.23, `loom.mikroorm-unsupported
// #scalar-array`, drained).
//
// `columnsOf` (typescript/emit/mikroorm.ts) filters out the two collection
// shapes it already mapped — `X id[]` (a pivot Row) and `<VO>[]` (one inline
// jsonb column) — and routed everything else into `columnsForType`, whose
// `default` arm THREW on an `array` kind: `mikroorm: unsupported field kind
// 'array' … (validator gap)`, so `ddd generate system` aborted with a raw
// Error on a `.ddd` that parsed and validated clean.  `validateMikroOrmSupport`
// turned that crash into an honest `loom.mikroorm-unsupported#scalar-array`
// refusal; this suite pins the REPLACEMENT — the emitter now maps the field
// (mirroring `test/generator/typescript/scalar-collection-roundtrip.test.ts`,
// drizzle's own pin for the identical shape), and the validator no longer
// fires for it at all.
//
// MikroORM does NOT wrap a scalar `array: true` property in `ArrayType` (it
// does so only for a `string[]`/`number[]`/`array` TYPE name or an enum with
// `items`), so that spelling bound an `int[]` as the JSON text `[7,2,9]` and
// hydrated a `text[]` as the raw `{a,b}` literal (wave C3 D1/D3, booted on
// `collection-op-shapes` / `enum-collection`).  The emitter now names an
// explicit `type: new ArrayType(…)`, resolving the
// column to `<element column type>[]` on Postgres (native array support) —
// so `money[]`/`decimal[]` still round-trip through the SAME string
// conversion their scalar twins use (shared with drizzle: `projectFieldEntries`
// / `arrayElementHydrate`), and `int[]`/`string[]` keep the bare column.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { parseString } from "../../_helpers/parse.js";

const SOURCE = `
system M {
  subdomain S {
    context C with scaffoldHandlers {
      enum Kind { A, B }
      aggregate Cart with crudish {
        prices: money[]
        rates: decimal[]
        counts: int[]
        labels: string[]
        kinds: Kind[]
        one: money
      }
      repository Carts for Cart { }
    }
  }
  api A with scaffoldApi(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d {
    platform: node { persistence: mikroorm }
    contexts: [C]
    dataSources: [st]
    serves: A
    port: 4000
  }
}`;

describe("scalar-collection columns round-trip on mikroorm", () => {
  it("declares a native array property per element kind", async () => {
    const files = await generateSystemFiles(SOURCE);
    const entities = nodeFile(files, "d/db/entities.ts")!;
    // money/decimal keep their scale-preserving explicit columnType, with the
    // trailing `[]` MikroORM's own auto-append would otherwise supply — set
    // explicitly here because an explicit `columnType` suppresses it.
    expect(entities).toContain('prices: { type: new ArrayType(), columnType: "numeric(19,4)[]" },');
    expect(entities).toContain('rates: { type: new ArrayType(), columnType: "numeric[]" },');
    // An explicit `ArrayType` type suppresses MikroORM's own column derivation, so
    // int/string/enum pin their native `<element column type>[]` too; a
    // numeric element converts back to a JS number the way its scalar twin does.
    expect(entities).toContain(
      'counts: { type: new ArrayType((i) => +i), columnType: "integer[]" },',
    );
    expect(entities).toContain('labels: { type: new ArrayType(), columnType: "text[]" },');
    expect(entities).toContain('kinds: { type: new ArrayType(), columnType: "text[]" },');
    // String-tier ABSENCE (no booted tier type-checks an EntitySchema): a
    // `customType` key is not part of `EntitySchemaProperty`, so tsc rejects it.
    expect(entities).not.toContain("customType");
    expect(entities).toContain(
      'import {\n  ArrayType,\n  EntitySchema,\n} from "@mikro-orm/core";',
    );
    // The Row class field types are TS arrays of the element's own TS type.
    expect(entities).toContain("prices!: string[];");
    expect(entities).toContain("rates!: string[];");
    expect(entities).toContain("counts!: number[];");
    expect(entities).toContain("labels!: string[];");
    expect(entities).toContain("kinds!: string[];");
  });

  it("hydrates money[]/decimal[] elements and leaves int[]/string[]/enum[] bare — same as drizzle", async () => {
    const files = await generateSystemFiles(SOURCE);
    const repo = nodeFile(files, "d/db/repositories/cart-repository.ts")!;
    expect(repo).toContain("prices: (row.prices ?? []).map((__v) => new Decimal(__v))");
    expect(repo).toContain("rates: (row.rates ?? []).map((__v) => Number(__v))");
    expect(repo).toContain("counts: row.counts");
    expect(repo).toContain("labels: row.labels");
    expect(repo).toContain("kinds: row.kinds");
    expect(repo).not.toContain("counts: (row.counts");

    // WRITE: the symmetric stringification for money/decimal, bare otherwise —
    // the shared `projectFieldEntries` arm, unchanged from drizzle.
    expect(repo).toContain(
      "prices: aggregate.prices.map((__v) => __v.toFixed(4, Decimal.ROUND_HALF_EVEN))",
    );
    expect(repo).toContain("rates: aggregate.rates.map((__v) => String(__v))");
    expect(repo).toContain("counts: aggregate.counts,");
  });

  it("no longer refuses a scalar-array root field on mikroorm", async () => {
    const { model } = await parseString(SOURCE, { validate: false });
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model)));
    expect(diags.filter((d) => d.code === "loom.mikroorm-unsupported")).toEqual([]);
  });
});
