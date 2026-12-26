// `shape: { Agg: relational|embedded|document }` saving-shape map on a
// `resource` binding (D-DOCUMENT-AXIS).  Surface + IR coverage: the map parses,
// the AST reader (`declaredShapeOf`) answers from it, and it threads through to
// `AggregateIR.savingShape` / `DataSourceIR.shapes`.

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { declaredShapeOf } from "../../../src/language/binding-layout.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Aggregate, Model } from "../../../src/language/generated/ast.js";
import { diagText } from "../../_helpers/diagnostics.js";
import { parseValid } from "../../_helpers/parse.js";

async function parse(src: string) {
  const { parseHelper } = await import("../../_helpers/versioned.js");
  const services = createDddServices(NodeFileSystem);
  const helper = parseHelper(services.Ddd);
  const doc = await helper(src, { validation: true });
  const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1).map(diagText);
  return { model: doc.parseResult.value as Model, errors };
}

function firstAgg(model: Model): Aggregate {
  const ctx = model.members.find((m) => m.$type === "BoundedContext") as
    | import("../../../src/language/generated/ast.js").BoundedContext
    | undefined;
  return ctx?.members.find((m) => m.$type === "Aggregate") as Aggregate;
}

const withBinding = (clause: string): string => `
context T { aggregate Cart { name: string } }
system Storage {
  storage pg { type: postgres }
  resource tState { for: T, kind: state, use: pg, ${clause} }
}
`;

describe("binding shape: { … } saving shape (D-DOCUMENT-AXIS)", () => {
  it("parses shape: document on the binding", async () => {
    const { model, errors } = await parse(withBinding("shape: { Cart: document }"));
    expect(errors).toEqual([]);
    expect(declaredShapeOf(firstAgg(model))).toBe("document");
  });

  it("parses shape: embedded and shape: relational", async () => {
    const e = await parse(withBinding("shape: { Cart: embedded }"));
    expect(e.errors).toEqual([]);
    expect(declaredShapeOf(firstAgg(e.model))).toBe("embedded");
    const r = await parse(withBinding("shape: { Cart: relational }"));
    expect(r.errors).toEqual([]);
    expect(declaredShapeOf(firstAgg(r.model))).toBe("relational");
  });

  it("omits shape when the binding names none (default relational at resolution)", async () => {
    const { model, errors } = await parse(withBinding('schema: "t"'));
    expect(errors).toEqual([]);
    expect(declaredShapeOf(firstAgg(model))).toBeUndefined();
  });

  it("coexists with persistedAs on another aggregate of the context", async () => {
    const { model, errors } = await parse(`
      context T {
        aggregate Cart { name: string }
        aggregate Ledger persistedAs: eventLog { note: string }
      }
      system Storage {
        storage pg { type: postgres }
        resource tState { for: T, kind: state, use: pg, shape: { Cart: document } }
      }
    `);
    expect(errors.filter((m) => /shape|Ledger/.test(m))).toEqual([]);
    expect(declaredShapeOf(firstAgg(model))).toBe("document");
  });

  it("rejects an unknown shape value", async () => {
    const { errors } = await parse(withBinding("shape: { Cart: blobby }"));
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe("shape threads to the IR (aggregate + dataSource)", () => {
  // The knob applies to state-stored aggregates (an entry naming a
  // `persistedAs: eventLog` aggregate is `loom.resource-layout-on-event-sourced`),
  // so `Cart` carries the saving shape and `Ledger` the event-log persistence the
  // `kind: eventLog` resource binds.
  const SRC = `
system Sys {
  subdomain Sales {
    context Shopping has handlers {
      aggregate Cart is optimisticallyConcurrent { name: string }
      aggregate Ledger persistedAs: eventLog { note: string }
    }
  }
  storage pg { type: postgres }
  resource cartState    { for: Shopping, kind: state, use: pg, shape: { Cart: document } }
  resource cartEvents   { for: Shopping, kind: eventLog, use: pg }
  deployable api {
    platform: dotnet
    contexts: [Shopping]
    dataSources: [cartEvents, cartState]
    port: 5000
    serves: none
}
}
`;

  it("AggregateIR.savingShape === document for a binding-declared document aggregate", async () => {
    const loom = lowerModel(await parseValid(SRC));
    const ctx = loom.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "Shopping")!;
    const cart = ctx.aggregates.find((a) => a.name === "Cart")!;
    expect(cart.savingShape).toBe("document");
    const ledger = ctx.aggregates.find((a) => a.name === "Ledger")!;
    expect(ledger.persistedAs).toBe("eventLog");
    expect(ledger.savingShape).toBeUndefined();
  });

  it("DataSourceIR.shape === embedded for a `shape: embedded` state binding", async () => {
    const loom = lowerModel(await parseValid(SRC));
    const ds = loom.systems[0]!.dataSources.find((d) => d.name === "cartState")!;
    expect(ds.shapes).toEqual({ Cart: "document" });
  });
});
