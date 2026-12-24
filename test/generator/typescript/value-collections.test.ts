// Value-object collections (`field: <VO>[]`) persist as an id-less child
// table — columns flattened from the value object, keyed by
// (parent_id, ordinal).  A plain relational shape (no Postgres array /
// jsonb), so it ports to any SQL backend sharing the database.

import { describe, expect, it } from "vitest";
import { generateSystemFiles, generateSystemFilesOnBackends } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const FIXTURE = `
system VA {
  subdomain S {
    context C has handlers {
      valueObject Cost { amount: decimal currency: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        name: string
        charges: Cost[]
      }
    }
  }
  api SApi has routes(of: S)
  deployable api { platform: node contexts: [C] dataSources: [cState] serves: SApi port: 3000 }
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
}
`;

/** FIXTURE generated on Hono (`api/`) and on Phoenix (`px/`). */
const generateBoth = () =>
  generateSystemFilesOnBackends(withPlurals(FIXTURE), "api", { node: "api", elixir: "px" });

function findFile(files: Map<string, string>, pattern: RegExp): string {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  throw new Error(`no generated file matched ${pattern}`);
}

describe("value-object collection — child-table persistence (Hono)", () => {
  it("emits an id-less child table with the VO's flattened columns", async () => {
    const files = await generateBoth();
    const schema = findFile(files, /api\/c\/schema\.ts$/);
    // No scalar text() fallback for the VO array …
    expect(schema).not.toMatch(/charges:\s*text\(/);
    // … a dedicated child table instead.
    // Schema-qualified: the deployable binds a `resource` for context `C`, so
    // both tables land in the `c` Postgres schema rather than the default one.
    expect(schema).toMatch(/export const orderCharges = cSchema\.table\("order_charges"/);
    // owner FK + ordinal + the value object's flattened columns.  The owner is
    // a guid-id aggregate, so the FK is uuid (lockstep with the migration).
    expect(schema).toMatch(/parentId:\s*uuid\("order_id"\)\.notNull\(\)/);
    expect(schema).toMatch(/ordinal:\s*integer\("ordinal"\)\.notNull\(\)/);
    expect(schema).toMatch(/amount:\s*numeric\(/);
    expect(schema).toMatch(/currency:\s*text\(/);
    // keyed by (parent_id, ordinal), no surrogate id
    expect(schema).toMatch(/primaryKey\(\{ columns: \[table\.parentId, table\.ordinal\] \}\)/);
  });

  it("the repository loads child rows into the VO list and replaces them on save", async () => {
    const files = await generateBoth();
    const repo = findFile(files, /order\.repository\.ts$/);
    expect(repo).toMatch(
      /from\(schema\.orderCharges\)\.where\(eq\(schema\.orderCharges\.parentId, id\)\)\.orderBy\(schema\.orderCharges\.ordinal\)/,
    );
    expect(repo).toMatch(/new Cost\(Number\(r\.amount\), r\.currency\)/);
    expect(repo).toMatch(
      /tx\.delete\(schema\.orderCharges\)\.where\(eq\(schema\.orderCharges\.parentId, aggregate\.id\)\)/,
    );
    expect(repo).toMatch(
      /tx\.insert\(schema\.orderCharges\)\.values\(\{ parentId: aggregate\.id as string, ordinal: i, amount: storedDecimal\(e\.amount\), currency: e\.currency \}\)/,
    );
  });
});

describe("value-object collection — migration (relational child table, all backends)", () => {
  it("the Hono migration creates the child table and drops the parent column", async () => {
    const files = await generateBoth();
    const sql = findFile(files, /api\/migrations\/contexts\/.*\.sql$/);
    expect(sql).toMatch(/CREATE TABLE "c"\."order_charges" \(/);
    expect(sql).toMatch(/"amount"\s+DECIMAL/i);
    expect(sql).toMatch(/PRIMARY KEY \("order_id", "ordinal"\)/);
    // The parent table carries no `charges` column — the data is in the
    // child.  Bound the slice to the `orders` CREATE statement: FK
    // ordering now emits the parent before its `order_charges` child, so
    // slicing to end-of-file would wrongly pull in the child table.
    const ordersStart = sql.indexOf('CREATE TABLE "c"."orders"');
    const ordersTable = sql.slice(ordersStart, sql.indexOf(");", ordersStart));
    expect(ordersTable).not.toMatch(/charges/);
  });

  it("the Phoenix migration creates the id-less child table and drops the parent column", async () => {
    const files = await generateBoth();
    // A dedicated child-table migration (the shared `(parent_fk, ordinal)` key +
    // flattened VO columns) — NOT an inline `{:array, :map}` column.
    const child = findFile(files, /px\/.*migrations\/.*create_order_charges\.exs$/);
    expect(child).toMatch(/create table\(:order_charges, primary_key: false/);
    expect(child).not.toMatch(/add :id,/);
    expect(child).toMatch(
      /add :order_id, references\(:orders, prefix: "c", type: :uuid, on_delete: :delete_all\), null: false, primary_key: true/,
    );
    expect(child).toMatch(/add :ordinal, :integer, null: false, primary_key: true/);
    expect(child).toMatch(/add :amount, :decimal/);
    expect(child).toMatch(/add :currency, :text/);
    // The parent migration carries no `charges` column.
    const orders = findFile(files, /px\/priv\/repo\/migrations\/.*create_orders\.exs$/);
    expect(orders).not.toMatch(/:charges/);
    expect(orders).not.toMatch(/\{:array, :map\}/);
  });

  it("the Phoenix Ecto schema models the VO array as a child has_many, stripped from the wire", async () => {
    const files = await generateBoth();
    const order = findFile(files, /px\/.*\/order\.ex$/);
    // `has_many` onto the child schema, ordinal-ordered (preload_order) and
    // replace-on-save; the field is gone from the schema's own `field` block.
    expect(order).toMatch(
      /has_many :charges, \S+\.OrderCharges, foreign_key: :order_id, on_replace: :delete, preload_order: \[asc: :ordinal\]/,
    );
    expect(order).not.toMatch(/field :charges/);
    // The child schema Jason-encodes ONLY the value object's own fields —
    // synthetic id / parent FK / ordinal stripped, so the wire stays
    // `[{amount,currency},…]`.
    const child = findFile(files, /px\/.*\/order_charges\.ex$/);
    expect(child).toMatch(/@derive \{Jason\.Encoder, only: \[:amount, :currency\]\}/);
    expect(child).toMatch(
      /belongs_to :order, \S+\.Order, foreign_key: :order_id, type: :binary_id/,
    );
    expect(child).toMatch(/field :ordinal, :integer/);
  });
});

// Optional fields whose wire type is already nullable (`Cost[]?`) must emit
// `.nullish()` exactly once in the Hono response schema — `zodForResponse`
// used to add it for the `optional` flag on top of the type's own
// nullability, producing a redundant `.nullish().nullish()`.
const OPT_FIXTURE = `
system VB {
  subdomain S {
    context C has handlers {
      valueObject Cost { amount: decimal currency: string }
      aggregate Bill is optimisticallyConcurrent, has crud {
        name: string
        note: string?
        surcharges: Cost[]?
      }
    }
  }
  api SApi has routes(of: S)
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable api { platform: node contexts: [C] dataSources: [cState] serves: SApi port: 3000 }
}
`;

describe("optional response fields — single .nullish()", () => {
  it("an optional T? / VO[]? field is not double-nullished in the response DTO", async () => {
    const files = await generateSystemFiles(withPlurals(OPT_FIXTURE));
    const routes = findFile(files, /bill\.routes\.ts$/);
    expect(routes).not.toMatch(/\.nullish\(\)\.nullish\(\)/);
    // …and the optional fields are still nullable (single).
    expect(routes).toMatch(/note:\s*z\.string\(\)\.nullish\(\)/);
    expect(routes).toMatch(/surcharges:\s*z\.array\(CostSchema\)\.nullish\(\)/);
  });
});
