// A `derived` getter declared on an abstract base is a member of every
// concrete below it: it sits on the concrete's IR, on its scaffolded
// `<Agg>Response` record and so on its wire, and a base `display` labels a
// reference to the concrete.

import { describe, expect, it } from "vitest";
import { responseWireFor } from "../../src/ir/util/response-wire.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (layout: string) => `
  system S {
    subdomain D {
      context C has handlers {
        abstract aggregate Party is optimisticallyConcurrent {
          name: string
          function loud(): string = name + "?"
          derived display: string = loud()
        }
        abstract aggregate Person extends Party is optimisticallyConcurrent {
          derived shout: string = name + "!"
          derived nick: string = name
        }
        aggregate Driver extends Person is optimisticallyConcurrent, has crud { license: string }
        aggregate Cook extends Person is optimisticallyConcurrent, has crud { dish: string  derived shout: string = dish }
        aggregate Clerk extends Person is optimisticallyConcurrent, has crud { nick: string }
        aggregate Policy is optimisticallyConcurrent, has crud { holder: Driver id }
      }
    }
    api A has routes(of: D)
    storage pg { type: postgres }
    resource st { for: C, kind: state, use: pg${layout} }
    ui W has scaffold(subdomains: [D], api: [A]) { }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web { platform: web, targets: api, ui: W { A: api }, design: shadcn, port: 3001 }
  }
`;

const layouts = {
  sharedTable: "",
  ownTable:
    ", inheritanceUsing: { Party: ownTable, Person: ownTable, Driver: ownTable, Cook: ownTable, Clerk: ownTable }",
};

describe.each(Object.entries(layouts))("inherited derived getters (%s)", (_name, layout) => {
  const build = async () => {
    const loom = await buildLoomModel(model(layout));
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    const agg = (name: string) => ctx.aggregates.find((a) => a.name === name)!;
    return { loom, ctx, agg };
  };
  const derivedRows = async (name: string): Promise<string[]> => {
    const { ctx, agg } = await build();
    return responseWireFor(ctx.payloads, agg(name))
      .filter((r) => r.source === "derived")
      .map((r) => r.name);
  };

  it("a concrete's wire carries the whole chain's getters, root-most first", async () => {
    expect(await derivedRows("Driver")).toEqual(["display", "shout", "nick"]);
  });

  it("a nearer declaration of the name wins, whether a getter or a field", async () => {
    expect(await derivedRows("Cook")).toEqual(["display", "nick", "shout"]);
    expect(await derivedRows("Clerk")).toEqual(["display", "shout"]);
  });

  it("a function an inherited getter calls comes with it", async () => {
    const { agg } = await build();
    expect(agg("Driver").functions.map((f) => f.name)).toEqual(["loud"]);
  });

  it("an inherited `display` labels a reference to the concrete", async () => {
    const { loom } = await build();
    const codes = validateLoomModel(loom).map((d) => d.code);
    expect(codes).not.toContain("loom.ui-id-ref-no-display");
  });
});

describe("a concrete with no `display` anywhere on its chain", () => {
  it("is still refused as a reference target", async () => {
    const loom = await buildLoomModel(
      model("").replace("derived display: string = loud()", "derived title: string = loud()"),
    );
    const codes = validateLoomModel(loom).map((d) => d.code);
    expect(codes).toContain("loom.ui-id-ref-no-display");
  });
});
