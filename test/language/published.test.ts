// `published` on a context's event, enum, value object or record.
//
// A published declaration carries only built-ins, ids, root-level types and
// published types; another context uses only a context's ids and its
// published declarations; `published` on a root-level declaration, the
// shared kernel, is redundant and only warned about.  The printer writes the word back.

import { describe, expect, it } from "vitest";
import { printStructural } from "../../src/language/print/print-structural.js";
import { parseString } from "../_helpers/parse.js";

async function codes(src: string, severity = 1): Promise<string[]> {
  const { diagnostics } = await parseString(src);
  return diagnostics
    .filter((d) => d.severity === severity)
    .map((d) => `${d.range.start.line + 1} ${String(d.code)}`);
}

const CARRIES = "loom.published-carries-internal";
const FOREIGN = "loom.foreign-internal-declaration";

describe("loom.published-carries-internal", () => {
  const src = (body: string) => `
system S {
  context Orders {
    enum Priority { Low, High }
    valueObject Note { text: string }
    published valueObject Line { qty: int }
    aggregate Order with crudish { priority: Priority }
    repository Orders for Order
${body}
  }
}`;

  it.each([
    ["an event field", "published event E { p: Priority }"],
    ["a value object field", "published valueObject V { n: Note }"],
    ["a record field", "published command C { n: Note }"],
    ["a list element", "published event E { ps: Priority[] }"],
    ["an optional element", "published event E { n: Note? }"],
    ["a union arm", "published payload U = Note or Line"],
  ])("fires on %s", async (_, decl) => {
    expect(await codes(src(decl))).toEqual([`9 ${CARRIES}`]);
  });

  it.each([
    ["ids", "published event E { order: Order id }"],
    ["built-ins", "published event E { at: datetime  n: int  s: string[] }"],
    ["published types", "published enum P2 { A, B }\npublished event E { p: P2 }"],
    ["an unpublished declaration's internal types", "event E { p: Priority  n: Note }"],
  ])("accepts %s", async (_, decl) => {
    expect(await codes(src(decl))).toEqual([]);
  });

  it("accepts root-level types", async () => {
    expect(
      await codes(`
valueObject Cost { amount: decimal }
system S { context Orders { published event E { total: Cost } } }`),
    ).toEqual([]);
  });
});

describe("loom.published-root-level", () => {
  it.each([
    "published enum CurrencyCode { EUR }",
    "published valueObject Cost { amount: decimal }",
    "published payload Page { n: int }",
  ])("warns on `%s`, and accepts it", async (decl) => {
    const src = `${decl}\nsystem S { context C { } }`;
    expect(await codes(src, 2)).toEqual(["1 loom.published-root-level"]);
    expect(await codes(src)).toEqual([]);
  });
});

describe("loom.foreign-internal-declaration", () => {
  const src = (mark: string, use: string) => `
system S {
  context Billing {
    ${mark}enum Kind { Card, Cash }
    ${mark}event Invoiced { invoice: Invoice id }
    ${mark}command Charge { amount: int }
    aggregate Invoice with crudish { amount: int }
    repository Invoices for Invoice
  }
  context Ledger {
${use}
  }
}`;

  const uses: [string, string][] = [
    ["a type", "    aggregate Entry with crudish { kind: Billing.Kind }"],
    ["a workflow subscription", "    workflow book { on(e: Billing.Invoiced) { } }"],
    [
      "a projection fold",
      "    projection Totals keyed by invoice { invoice: Billing.Invoice id\n n: int\n on(e: Billing.Invoiced) { n := n + 1 } }",
    ],
    [
      "a send",
      "    workflow pay { on(e: Billing.Invoiced) { send Billing.Charge { amount: 1 } } }",
    ],
  ];

  it.each(uses)("fires on %s of an internal declaration", async (_, use) => {
    expect((await codes(src("", use))).filter((c) => c.endsWith(FOREIGN)).length).toBeGreaterThan(
      0,
    );
  });

  it.each(uses)("accepts %s of a published declaration", async (_, use) => {
    expect((await codes(src("published ", use))).filter((c) => c.endsWith(FOREIGN))).toEqual([]);
  });

  it("accepts another context's aggregate id without a word", async () => {
    expect(
      await codes(
        src(
          "",
          "    aggregate Entry with crudish { invoice: Billing.Invoice id }\n    repository Entries for Entry",
        ),
      ),
    ).toEqual([]);
  });
});

describe("`published` as a name", () => {
  it("stays a legal enum value and field name", async () => {
    expect(
      await codes(`
system S {
  context Blog {
    enum Status { draft, published }
    aggregate Post with crudish { status: Status  published: bool }
  }
}`),
    ).toEqual([]);
  });
});

describe("printing `published`", () => {
  it("writes the word back on each kind", async () => {
    const { model, errors } = await parseString(`
system S {
  context Orders {
    published enum Priority { Low, High }
    published valueObject Line { qty: int }
    published command PlaceOrder { qty: int }
    published payload Either = Line or PlaceOrder
    published event OrderPlaced crossTenant { qty: int }
    event Internal { qty: int }
  }
}`);
    expect(errors).toEqual([]);
    const printed = model.members.map(printStructural).join("\n");
    for (const line of [
      "published enum Priority",
      "published valueObject Line",
      "published command PlaceOrder",
      "published payload Either = Line or PlaceOrder",
      "published event OrderPlaced crossTenant",
    ]) {
      expect(printed).toContain(line);
    }
    expect(printed).toMatch(/\n\s*event Internal/);
  });
});
