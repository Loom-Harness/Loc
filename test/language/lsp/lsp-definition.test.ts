import { NodeFileSystem } from "langium/node";
import { expectGoToDefinition } from "langium/test";
import { describe, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";

// ---------------------------------------------------------------------------
// Go-to-definition tests.  Each test marks the cursor with `<|>`
// (index 0) and the expected target range with `<|...|>` (rangeIndex 0).
//
// Verifies Langium's default definition provider resolves every
// cross-reference grammar element correctly.  Where the default
// fails, the test calls out the gap so we know which override to ship.
// ---------------------------------------------------------------------------

const services = createDddServices(NodeFileSystem).Ddd;
const expectDef = expectGoToDefinition(services);

describe("DefinitionProvider — built-in cross references", () => {
  it("X id jumps to the Aggregate", async () => {
    await expectDef({
      text: `
        context Sales {
          aggregate <|Order|> {
            customerId: string
          }
          aggregate Customer {
            primaryOrder: <|>Order id
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("contains lines: <Part> jumps to the EntityPart", async () => {
    await expectDef({
      text: `
        context Sales {
          aggregate Order {
            entity <|OrderLine|> {
              qty: int
            }
            contains lines: <|>OrderLine[]
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("named-type ref jumps to the ValueObject", async () => {
    await expectDef({
      text: `
        context Sales {
          valueobject <|Cost|> {
            amount: decimal
            currency: string
          }
          aggregate Order {
            price: <|>Cost
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("enum-typed property jumps to the EnumDecl", async () => {
    await expectDef({
      text: `
        context Sales {
          enum <|Status|> { Open, Closed }
          aggregate Order {
            status: <|>Status
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("repository ... for X jumps to the Aggregate", async () => {
    await expectDef({
      text: `
        context Sales {
          aggregate <|Order|> {
            customerId: string
          }
          repository Orders for <|>Order { }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("emit ... jumps to the EventDecl", async () => {
    await expectDef({
      text: `
        context Sales {
          event <|OrderConfirmed|> {
            order: Order id
          }
          aggregate Order {
            customerId: string
            operation confirm() {
              emit <|>OrderConfirmed { order: id }
            }
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("contexts: <BoundedContext> jumps to the context declaration", async () => {
    await expectDef({
      text: `
        system Acme {
          subdomain Sales {
            context <|S|> { aggregate Order { x: int } }
          }
          deployable api {
            platform: node
            contexts: [<|>S]
            port: 3000
          serves: none
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("targets: <Deployable> jumps to the Deployable", async () => {
    await expectDef({
      text: `
        system Acme {
          subdomain Sales {
            context S { aggregate Order { x: int } }
          }
          deployable <|api|> {
            platform: node
            contexts: [S]
            port: 3000
          }
          deployable web {
            platform: web
            design: mantine
            targets: <|>api
            port: 5173
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });
});

describe("DefinitionProvider — member access", () => {
  it("`this.<col>` jumps to the Property declaration", async () => {
    await expectDef({
      text: `
        context Sales {
          aggregate Order {
            <|customerId|>: string
            function ownerId(): string = this.<|>customerId
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("`this.<containment>` jumps to the Containment declaration", async () => {
    await expectDef({
      text: `
        context Sales {
          aggregate Order {
            entity OrderLine { qty: int }
            contains <|lines|>: OrderLine[]
            derived count: int = this.<|>lines.count
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });

  it("`this.<vo>.<sub>` jumps to the value-object Property", async () => {
    await expectDef({
      text: `
        context Sales {
          valueObject Cost {
            <|amount|>: decimal
            currency: string
          }
          aggregate Order {
            price: Cost
            derived priceAmount: decimal = this.price.<|>amount
          }
        }`,
      index: 0,
      rangeIndex: 0,
    });
  });
});

describe("DefinitionProvider — plain-name uses", () => {
  const model = (at: { factory?: string; service?: string; arg?: string }, mark: string) => {
    const decl = (name: string) => (mark === name ? `<|${name}|>` : name);
    return `
      system S {
        subdomain ${decl("Core")} { context C {
          aggregate ${decl("Payout")} { note: string }
          domainService ${decl("Pricing")} { operation quote(n: int): int { return n } }
          workflow W { create(n: int) {
            let r = ${at.factory ?? ""}Payout.create(note: "x")
            let q = ${at.service ?? ""}Pricing.quote(n)
          } }
        } }
        api A has routes(of: ${at.arg ?? ""}Core)
      }`;
  };

  it.each([
    ["a factory receiver jumps to the Aggregate", { factory: "<|>" }, "Payout"],
    ["a domain-service receiver jumps to the service", { service: "<|>" }, "Pricing"],
    ["a macro argument jumps to the Subdomain", { arg: "<|>" }, "Core"],
  ])("%s", async (_, at, name) => {
    await expectDef({ text: model(at, name), index: 0, rangeIndex: 0 });
  });
});
