// A field that becomes a reference, or stops being one, moves between `cust` and
// `cust_id`.  Its values stay: the column is renamed and then changed in place, as
// when the two had one name.  So does a context that changes to or from a frozen
// backend, whose references are named after the field alone.

import { describe, expect, it } from "vitest";
import { renderPgStep } from "../../src/generator/sql-pg.js";
import { recordChain } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

const model = (order: string, { platform = "node", types = "", step = "" } = {}) =>
  withPlurals(`
system Shop { subdomain S { context C has handlers {
  ${types}
  aggregate Cust is optimisticallyConcurrent, has crud { name: string }
  aggregate Order is optimisticallyConcurrent, has crud { ${order} }
 } }
  api A has routes(of: S)  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable d { platform: ${platform} contexts: [C] dataSources: [st] serves: A port: 4002 } }
${step}
`);

/** The SQL of the generation that takes `from` to `to`, a line per statement. */
async function change(from: string, to: string): Promise<string[]> {
  const chain = await recordChain([from, to]);
  const entries = chain.entries.filter((e) => e.module === "C");
  expect(entries).toHaveLength(2);
  return entries[1]!.steps.flatMap((s) => renderPgStep(s)).map((l) => l.replace(/\s+/g, " "));
}

const renames = (sql: readonly string[]) => sql.filter((l) => / RENAME COLUMN /.test(l));
const losses = (sql: readonly string[]) =>
  sql.filter((l) => /DROP COLUMN|ADD COLUMN/.test(l)).map((l) => l.split(" ALTER TABLE")[0]);

describe("a field that becomes a reference keeps its data", () => {
  const cases: Record<string, [from: string, to: string, renamed: string[], added?: string[]]> = {
    "text to a reference": [
      model("cust: string"),
      model("cust: Cust id"),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "cust" TO "cust_id";'],
    ],
    "a reference to text": [
      model("cust: Cust id"),
      model("cust: string"),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "cust_id" TO "cust";'],
    ],
    "an unchecked reference to text": [
      model("cust: Cust id unchecked"),
      model("cust: string"),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "cust_id" TO "cust";'],
    ],
    "a guid to a reference": [
      model("cust: guid"),
      model("cust: Cust id"),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "cust" TO "cust_id";'],
    ],
    "in a value object": [
      model("deal: Deal", { types: "valueObject Deal { cust: string  n: int }" }),
      model("deal: Deal", { types: "valueObject Deal { cust: Cust id  n: int }" }),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "deal_cust" TO "deal_cust_id";'],
    ],
    "in a part": [
      model("contains lines: Line[]  entity Line { cust: string }"),
      model("contains lines: Line[]  entity Line { cust: Cust id }"),
      ['ALTER TABLE "c"."lines" RENAME COLUMN "cust" TO "cust_id";'],
    ],
    "with a new name": [
      model("cust: string"),
      model("buyer: Cust id", { step: 'migration "buyer" { Order.cust -> buyer }' }),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "cust" TO "buyer_id";'],
    ],
    "a reference to text with a new name": [
      model("cust: Cust id"),
      model("buyer: string", { step: 'migration "buyer" { Order.cust -> buyer }' }),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "cust_id" TO "buyer";'],
    ],
    "with a new name, the old one taken by a text": [
      model("cust: Cust id"),
      model("cust: string?  buyer: Cust id?", {
        step: 'migration "buyer" { Order.cust -> buyer }',
      }),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "cust_id" TO "buyer_id";'],
      ['ALTER TABLE "c"."orders" ADD COLUMN "cust" TEXT NULL;'],
    ],
    "a text with a new name, the old one taken by a reference": [
      model("cust: string"),
      model("cust: Cust id?  buyer: string?", {
        step: 'migration "buyer" { Order.cust -> buyer }',
      }),
      ['ALTER TABLE "c"."orders" RENAME COLUMN "cust" TO "buyer";'],
      ['ALTER TABLE "c"."orders" ADD COLUMN "cust_id" UUID NULL;'],
    ],
    // The old column is still the model's, so nothing moves and nothing is lost.
    "a step whose old column a field of the model still has": [
      model("cust: Cust id"),
      model("cust: Cust id?  buyer: string?", {
        step: 'migration "buyer" { Order.cust -> buyer }',
      }),
      [],
      ['ALTER TABLE "c"."orders" ADD COLUMN "buyer" TEXT NULL;'],
    ],
    "python to node": [
      model("cust: Cust id  payer: Cust id", { platform: "python" }),
      model("cust: Cust id  payer: Cust id"),
      [
        'ALTER TABLE "c"."orders" RENAME COLUMN "cust" TO "cust_id";',
        'ALTER TABLE "c"."orders" RENAME COLUMN "payer" TO "payer_id";',
      ],
    ],
    "node to python": [
      model("cust: Cust id  payer: Cust id"),
      model("cust: Cust id  payer: Cust id", { platform: "python" }),
      [
        'ALTER TABLE "c"."orders" RENAME COLUMN "cust_id" TO "cust";',
        'ALTER TABLE "c"."orders" RENAME COLUMN "payer_id" TO "payer";',
      ],
    ],
  };
  for (const [name, [from, to, renamed, added = []]] of Object.entries(cases)) {
    it(name, async () => {
      const sql = await change(from, to);
      expect(losses(sql)).toEqual(added);
      expect(renames(sql)).toEqual(renamed);
    });
  }

  it("the query for the values that stop the change names the column they are in", async () => {
    const refused = recordChain([model("cust: string"), model("cust: Cust id")], {
      allowDestructive: false,
    });
    await expect(refused).rejects.toThrow(/WHERE NOT pg_input_is_valid\("cust"::text, 'UUID'\)/);
  });

  it("two unrelated fields are not taken for one", async () => {
    // `code_id` holds a text, so it is no reference to anything `code` named.
    const sql = await change(model("code: string"), model("codeId: string?"));
    expect(renames(sql)).toEqual([]);
  });
});
