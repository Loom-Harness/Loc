// Regression coverage for the Acme-ERP multi-context Hono bundle: a set of
// generator bugs that only surfaced on a real multi-file workspace with an
// ambient shared kernel (root-level value objects / enums), a TPH aggregate
// hierarchy, `money`-typed events and server-managed datetime fields.  Each
// produced TypeScript that failed `tsc --noEmit` on the generated project.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { nodeFile } from "../../_helpers/node-layout.js";

/**
 * Emit the Hono project for a fixture of one `context { … }` block, optionally
 * preceded by ROOT-level declarations (the ambient shared kernel — value
 * objects / enums declared outside any context, which is what these
 * regressions are about).  A root declaration cannot live inside a `system`'s
 * subdomain, so the fixture is split at its first `context`: the prelude stays
 * at file root, the context is hosted by the smallest generatable system — one
 * subdomain, a postgres `state` resource, one node deployable `api`.
 */
async function gen(src: string): Promise<Map<string, string>> {
  const at = src.search(/\bcontext\s+[A-Z]\w*\s*\{/);
  const prelude = src.slice(0, at);
  // `scaffoldApi(of: D)` routes through the handlers `scaffoldHandlers` writes.
  const context = src.slice(at).replace(/^(context\s+[A-Z]\w*)\s*\{/, "$1 with scaffoldHandlers {");
  const name = /\bcontext\s+([A-Z]\w*)/.exec(context)![1]!;
  return genHosted(`
    ${prelude}
    system Sys {
      subdomain D {
        ${context}
      }
      api A with scaffoldApi(of: D)
      storage primary { type: postgres }
      resource st { for: ${name}, kind: state, use: primary }
      deployable api {
        platform: node
        contexts: [${name}]
        dataSources: [st]
        serves: A
        port: 3000
      }
    }
  `);
}

/**
 * Generate a fixture that spells its whole `system` — the two TPH fixtures
 * below (TPH is a HOSTED capability: `loom.tph-backend-unsupported` fires for a
 * hierarchy no backend deployable hosts), and `gen` once it has wrapped its
 * context.  The map is re-keyed to drop the `api/` deployable directory, so the
 * assertions read project-relative paths.
 */
async function genHosted(src: string): Promise<Map<string, string>> {
  const files = await generateSystemFiles(src);
  return new Map([...files].map(([k, v]) => [k.replace(/^api\//, ""), v]));
}

describe("Hono ERP-bundle generator regressions", () => {
  it("a root value object's own function constructs itself with `new` and numeric arithmetic", async () => {
    // `Cost.plus` returns a `Cost { … }` literal referencing `Cost` (and
    // its own `amount` field) from inside its own body — lowered with no
    // `env.ctx`.  Before the ambient decl index it lowered to a `free` call
    // (`Cost(…)`, missing `new`) with the `+` mis-rendered as string concat.
    const files = await gen(`
      valueObject Cost {
        amount: decimal
        currency: string
        function plus(other: Cost): Cost =
          Cost { amount: amount + other.amount, currency: currency }
      }
      context Ledger {
        aggregate Entry {
          balance: Cost
          create(balance: Cost) { balance := balance }
        }
        repository Entries for Entry { }
      }
    `);
    const vo = nodeFile(files, "domain/value-objects.ts") ?? "";
    const plus = vo.match(/plus\(other: Cost\)[^\n]*/)?.[0] ?? "";
    expect(plus, "plus body located").not.toEqual("");
    expect(plus, "constructs with new").toContain("new Cost(");
    // Numeric — and, `amount` being a `decimal`, EXACT (RS-37): decimal.js,
    // narrowed once.  Either way not a string concat.
    expect(plus, "exact numeric add, not string concat").toContain(
      "new Decimal(this.amount).plus(other.amount).toNumber()",
    );
    expect(plus, "no String() wrapping of the numeric operand").not.toContain(
      "String(this.amount)",
    );
  });

  it("value-object functions are public (invoked across aggregate boundaries)", async () => {
    const files = await gen(`
      valueObject Percentage {
        value: decimal
        function asFraction(): decimal = value / 100
      }
      context Sales {
        aggregate Deal {
          amount: decimal
          probability: Percentage
          derived weighted: decimal = amount * probability.asFraction()
          create(amount: decimal, probability: Percentage) {
            amount := amount
            probability := probability
          }
        }
        repository Deals for Deal { }
      }
    `);
    const vo = nodeFile(files, "domain/value-objects.ts") ?? "";
    expect(vo, "asFraction emitted").toMatch(/asFraction\(\)/);
    expect(vo, "asFraction must NOT be private").not.toMatch(/private\s+asFraction/);
  });

  it("events with a `money`-typed field import Decimal", async () => {
    const files = await gen(`
      context Finance {
        event Debited { amount: money, at: datetime }
        aggregate Ledger {
          balance: money
          create(balance: money) { balance := balance }
        }
        repository Ledgers for Ledger { }
      }
    `);
    const events = nodeFile(files, "domain/events.ts") ?? "";
    expect(events, "event uses Decimal").toContain("Decimal");
    expect(events, "Decimal is imported").toMatch(/import Decimal from "decimal\.js"/);
  });

  it("a domain test's `create({…})` coerces ids / value objects / datetimes to their domain types", async () => {
    const files = await gen(`
      context Sales {
        valueObject Address {
          line1: string
          line2: string?
          city: string
        }
        aggregate Order with crudish {
          reference: string
          buyerId: Order id
          shipTo: Address
          placedAt: datetime
          test "creates" {
            let o = Order.create(
              reference: "R1",
              buyerId: "00000000-0000-0000-0000-000000000001",
              shipTo: { line1: "1 Main St", city: "Town" },
              placedAt: "2020-01-01T00:00:00Z"
            )
            expect(o.reference).toBe("R1")
          }
        }
        repository Orders for Order { }
      }
    `);
    const test = nodeFile(files, "domain/order.test.ts") ?? "";
    const create = test.match(/Order\.create\([\s\S]*?\}\);/)?.[0] ?? "";
    expect(create, "create call located").not.toEqual("");
    // `X id` string → branded ctor.
    expect(create, "id brands").toContain(
      'buyerId: Ids.OrderId("00000000-0000-0000-0000-000000000001")',
    );
    // bare object → VO ctor, omitted optional line2 filled with null.
    expect(create, "value object constructs, gap-filled").toContain(
      'shipTo: new Address("1 Main St", null, "Town")',
    );
    // datetime string → Date.
    expect(create, "datetime constructs").toContain('placedAt: new Date("2020-01-01T00:00:00Z")');
    // The raw untyped forms must be gone.
    expect(create, "no raw id string").not.toMatch(/buyerId:\s*"0000/);
    expect(create, "no bare shipTo object").not.toMatch(/shipTo:\s*\(?\{ line1:/);
  });

  it("a TPH concrete subtype's repository delete targets the shared base table", async () => {
    const files = await genHosted(`
      system Sys {
        subdomain D {
          context Crm with scaffoldHandlers {
            abstract aggregate Contact {
              email: string
            }
            aggregate PersonContact extends Contact with crudish {
              firstName: string
            }
            repository PersonContacts for PersonContact { }
          }
        }
        storage primary { type: postgres }
        resource crmState { for: Crm, kind: state, use: primary, inheritanceUsing: { Contact: sharedTable } }
        deployable api {
          platform: node
          contexts: [Crm]
          dataSources: [crmState]
          port: 3000
          serves: none
}
      }
    `);
    const repo = nodeFile(files, "db/repositories/personContact-repository.ts") ?? "";
    const del = repo.match(/async delete\([\s\S]*?\n {2}\}/)?.[0] ?? "";
    expect(del, "delete method located").not.toEqual("");
    // The shared table is the base name pluralised (`contacts`), not the
    // subtype's own pluralisation (`personContacts`, which has no schema export).
    expect(del, "delete targets shared base table").toContain("schema.contacts");
    expect(del, "delete must NOT target the subtype table").not.toContain("schema.personContacts");
  });

  it("the TPH base reader hydrates a VO-nested money field with what it imports", async () => {
    // The reader selects the shared table once and hydrates each row inline as
    // its `kind`.  A concrete whose only money use is inside a VALUE OBJECT
    // still hydrates `new Decimal(...)`, so the import gate must look through
    // the value object (`aggregateUsesMoneyDeep`), or `Decimal` is used
    // unimported (TS2304).  The restrictions it applies are pinned in
    // `hono-tph-capability-filter.test.ts`.
    const files = await genHosted(`
      valueObject Cost { amount: money  currency: string }
      system Sys {
        subdomain D {
          context Catalog with scaffoldHandlers {
            abstract aggregate Product { title: string }
            aggregate Car extends Product { price: Cost }
            aggregate Bike extends Product { note: string }
            aggregate Depot { anchor: Product id }
            repository Cars for Car { }
            repository Bikes for Bike { }
            repository Depots for Depot { }
          }
        }
        storage primary { type: postgres }
        resource catalogState { for: Catalog, kind: state, use: primary, inheritanceUsing: { Product: sharedTable } }
        deployable api {
          platform: node
          contexts: [Catalog]
          dataSources: [catalogState]
          port: 3000
        serves: none
        }
      }
    `);
    const baseReader = nodeFile(files, "db/repositories/product-repository.ts") ?? "";
    expect(baseReader, "TPH base reader emitted").not.toEqual("");
    // The reader is ONE select over the shared table that hydrates each row as
    // its `kind`; a VO-nested money field hydrates inline, so the reader must
    // import what that hydration names.
    expect(baseReader, "base reader reads the shared table once per read").toContain(
      "from(schema.products)",
    );
    expect(baseReader, "base reader dispatches on kind").toContain(
      'case "Car": return [Car._rehydrate(',
    );
    expect(baseReader, "inline hydration of a VO's money uses Decimal").toContain("new Decimal(");
    expect(baseReader, "and the reader imports decimal.js").toContain(
      'import Decimal from "decimal.js";',
    );
    expect(baseReader, "and the value object it constructs").toMatch(
      /import \{ Cost \} from "\.\/value-objects";/,
    );
    // The concrete repository is where the VO's money is hydrated, and it must
    // still carry its own decimal.js import.
    const carRepo = nodeFile(files, "db/repositories/car-repository.ts") ?? "";
    expect(carRepo, "concrete repository emitted").not.toEqual("");
    expect(carRepo, "concrete repository hydrates money via Decimal").toContain("new Decimal(");
    expect(carRepo, "concrete repository imports decimal.js").toContain('from "decimal.js"');
  });
});
