// A `resource index:` is created by the migration and declared by the Drizzle
// schema.  Both have to put it on the table that holds the field: a shared-table
// subtype's field sits in its base's table, and an `ownTable` base's field in
// the table of every subtype.  Nothing booted can see a difference here: the
// migration alone creates the index, so only the two texts can be compared.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SOURCE = `
system Ix {
  subdomain Shop {
    context Sales has handlers {
      aggregate City has crud { name: string }
      abstract aggregate Party { name: string }
      aggregate Cust extends Party has crud { email: string  home: City id }
      aggregate Vend extends Party has crud { vat: string }
      abstract aggregate Doc { title: string }
      aggregate Memo extends Doc has crud { body: string }
      aggregate Letter extends Doc has crud { dest: string }
      aggregate Plain has crud {
        code: string
        contains lines: Line[]
        entity Line { sku: string }
      }
      aggregate Boxed has crud { label: string }
    }
  }
  api A has routes(of: Shop)
  storage pg { type: postgres }
  resource st {
    for: Sales, kind: state, use: pg
    shape: { Boxed: embedded }
    inheritanceUsing: { Party: sharedTable, Doc: ownTable }
    index: [Cust.email, Cust.home, Party.name, Doc.title, Plain.code, Line.sku, Boxed.label]
  }
  deployable d { platform: node  contexts: [Sales]  dataSources: [st]  serves: A  port: 4000 }
}
language Domain {
  term City { plural: Cities } term Party { plural: Parties } term Cust { plural: Custs }
  term Vend { plural: Vends } term Doc { plural: Docs } term Memo { plural: Memos }
  term Letter { plural: Letters } term Plain { plural: Plains } term Line { plural: Lines }
  term Boxed { plural: Boxeds }
}
`;

describe("a manual index in the Drizzle schema and in the migration", () => {
  it("sits on the same tables, once each", async () => {
    const files = [...(await generateSystemFiles(SOURCE))];
    const text = (ext: string) =>
      files
        .filter(([p]) => p.startsWith("d/") && p.endsWith(ext))
        .map(([, t]) => t)
        .join("\n");
    const migrated = [...text(".sql").matchAll(/CREATE INDEX "(\w+)"/g)].map((m) => m[1]!).sort();
    const declared = [...text("sales/schema.ts").matchAll(/: index\("(\w+)"\)/g)]
      .map((m) => m[1]!)
      .sort();
    expect(migrated).toEqual([
      "boxeds_label_idx",
      "letters_title_idx",
      "lines_plain_id_idx",
      "lines_sku_idx",
      "memos_title_idx",
      "parties_email_idx",
      "parties_home_id_idx",
      "parties_name_idx",
      "plains_code_idx",
    ]);
    expect(declared).toEqual(migrated);
  });
});
