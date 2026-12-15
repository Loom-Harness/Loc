// `Context.Name` names a declaration of another context in a type, an `X id`,
// a projection's `from` and `join`, and an event subscription.  It resolves to
// the same declaration as the bare name does, so the model lowers to the same
// IR either way.  Inside a context, the bare name of another context's
// declaration is refused.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { parseString, parseValid } from "../_helpers/parse.js";

const model = (q: (ctx: string) => string) => `
system S {
  subdomain Sales {
    context Customers {
      aggregate Customer with crudish { name: string  tier: Tier }
      published enum Tier { Gold, Silver }
      published valueObject Addr { city: string }
      published event CustomerJoined { customer: Customer id }
      repository Customers for Customer
    }
    context Orders {
      aggregate Order with crudish {
        customer: ${q("Customers")}Customer id
        tier: ${q("Customers")}Tier
        shipTo: ${q("Customers")}Addr
        total: int
      }
      repository Orders for Order
      projection OrdersWithName {
        total: int
        name: string
        from Order as o
        join ${q("Customers")}Customer as c on o.customer
        select total = o.total, name = c.name
      }
      projection Joins keyed by customer {
        customer: ${q("Customers")}Customer id
        n: int
        on(e: ${q("Customers")}CustomerJoined) { customer := e.customer  n := n + 1 }
      }
      workflow welcome {
        on(e: ${q("Customers")}CustomerJoined) { }
      }
    }
    context Reports {
      projection Names {
        n: int
        from ${q("Customers")}Customer as c
        select n = count()
      }
    }
  }
  storage pg { type: postgres }
  resource cs { for: Customers, kind: state, use: pg }
  resource os { for: Orders, kind: state, use: pg }
  deployable d { platform: node, contexts: [Customers, Orders, Reports], dataSources: [cs, os], port: 4000   serves: none
}
}`;

const BARE = model(() => "");
const QUALIFIED = model((c) => `${c}.`);

/** The lowered IR with source positions dropped.  The bare spelling is
 *  refused (`loom.foreign-name-unqualified`) but still links, so it lowers
 *  unvalidated. */
async function ir(src: string, validate = true): Promise<unknown> {
  const m = validate ? await parseValid(src) : (await parseString(src, { validate: false })).model;
  const lowered = enrichLoomModel(lowerModel(m));
  return JSON.parse(
    JSON.stringify(lowered, (k, v) =>
      k === "origin" || k === "span" || k === "loc" ? undefined : v,
    ),
  );
}

describe("context-qualified names", () => {
  it("parses and links in every qualifiable position", async () => {
    const { errors } = await parseString(QUALIFIED);
    expect(errors).toEqual([]);
  });

  it("lowers to the same IR as the bare spelling", async () => {
    expect(await ir(QUALIFIED)).toEqual(await ir(BARE, false));
  });

  it("prints back as written", async () => {
    const { model: m } = await parseString(QUALIFIED, { validate: false });
    const printed = printStructural(m.members[0]!);
    for (const spelling of [
      "customer: Customers.Customer id",
      "tier: Customers.Tier",
      "join Customers.Customer as c",
      "from Customers.Customer as c",
      "on(e: Customers.CustomerJoined)",
    ])
      expect(printed).toContain(spelling);
  });

  it("refuses a qualifier naming a context that does not declare the name", async () => {
    const { errors } = await parseString(
      BARE.replace(
        "customer: Customer id\n        tier",
        "customer: Orders.Customer id\n        tier",
      ),
    );
    expect(errors.join("\n")).toContain("Orders.Customer");
  });
});

describe("loom.foreign-name-unqualified", () => {
  const codes = async (src: string) =>
    (await parseString(src)).diagnostics
      .filter((d) => d.code === "loom.foreign-name-unqualified")
      .map((d) => `${d.range.start.line + 1}:${d.range.start.character + 1} ${d.message}`);

  it("refuses a bare foreign name in every qualifiable position", async () => {
    const found = await codes(BARE);
    // field type, enum, value object, join, fold, workflow subscription, fold key type, from
    expect(found).toHaveLength(8);
    expect(found[0]).toContain(
      "'Customer' is declared in context 'Customers', not in 'Orders'. Name it 'Customers.Customer'.",
    );
  });

  it("admits the qualified spelling, the enclosing context, the shared kernel and system level", async () => {
    expect(await codes(QUALIFIED)).toEqual([]);
    const kernel = QUALIFIED.replace(
      "system S {",
      "valueObject Kernel { v: int }\nsystem S {",
    ).replace("total: int\n      }", "total: int\n        k: Kernel\n      }");
    expect(await codes(kernel)).toEqual([]);
  });
});
