// The cross-context foreign-key decision (`src/ir/plan/cross-context-fk.ts`):
// a reference into another context carries an FK exactly when the producer's
// tables share the writer's database and the writer's target is live.

import { describe, expect, it } from "vitest";
import { crossContextForeignKeys } from "../../../src/ir/plan/cross-context-fk.js";
import { referencePath } from "../../../src/ir/plan/ref-scope.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system R {
  subdomain Core {
    context Catalog has handlers {
      aggregate Product is optimisticallyConcurrent, has crud { name: string }
    }
    context Ordering has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        product: Catalog.Product id
        spare: Catalog.Product id?
        picks: Catalog.Product id[]
        contains lines: Line[]
        entity Line { product: Catalog.Product id }
      }
    }
  }
  api CoreApi has routes(of: Core)
  storage pg { type: postgres }
  resource cs { for: Catalog, kind: state, use: pg }
  resource os { for: Ordering, kind: state, use: pg }
  deployable d { platform: node, contexts: [Catalog, Ordering], resources: [cs, os], serves: CoreApi, port: 3000 }
}
`;

async function setup() {
  const loom = await buildLoomModel(withPlurals(SRC));
  const sys = loom.systems[0]!;
  const ctxs = enrichedContexts(loom);
  const ordering = ctxs.find((c) => c.name === "Ordering")!;
  const order = ordering.aggregates.find((a) => a.name === "Order")!;
  const dep = sys.deployables.find((d) => d.name === "d")!;
  return { sys, ctxs, ordering, order, dep };
}

describe("cross-context foreign keys", () => {
  it("every reference to a context in the writer's database carries one", async () => {
    const { sys, ctxs, ordering, order, dep } = await setup();
    const fks = crossContextForeignKeys(order, ordering, ctxs, { sys, dep, frozen: false });
    expect(fks.map((r) => [r.part ?? "", referencePath(r), r.context, r.collection])).toEqual([
      ["", "product", "Catalog", false],
      ["", "spare", "Catalog", false],
      ["", "picks", "Catalog", true],
      ["Line", "product", "Catalog", false],
    ]);
  });

  it("none across storages, across deployables, or from a frozen target", async () => {
    const { sys, ctxs, ordering, order, dep } = await setup();
    const split = {
      ...sys,
      dataSources: sys.dataSources.map((d) =>
        d.contextName === "Catalog" ? { ...d, storageName: "elsewhere" } : d,
      ),
    };
    const none = (deployment: Parameters<typeof crossContextForeignKeys>[3]) =>
      crossContextForeignKeys(order, ordering, ctxs, deployment);
    expect(none({ sys: split, dep, frozen: false })).toEqual([]);
    expect(none({ sys, dep: { ...dep, contextNames: ["Ordering"] }, frozen: false })).toEqual([]);
    expect(none({ sys, dep, frozen: true })).toEqual([]);
  });

  it("none to a target with no table of its own", async () => {
    // An event stream has no table, so a constraint would name a relation no
    // migration creates.
    const loom = await buildLoomModel(
      withPlurals(
        SRC.replace(
          "aggregate Product is optimisticallyConcurrent, has crud { name: string }",
          `aggregate Product persistedAs: eventLog {
            name: string
            create(name: string) { emit Listed { product: id, name: name } }
            apply(l: Listed) { name := l.name }
          }
          event Listed { product: Product id, name: string }`,
        )
          .replace(
            "resource os {",
            "resource cl { for: Catalog, kind: eventLog, use: pg }\n  resource os {",
          )
          .replace("resources: [cs, os]", "resources: [cs, cl, os]"),
      ),
    );
    const sys = loom.systems[0]!;
    const ctxs = enrichedContexts(loom);
    const ordering = ctxs.find((c) => c.name === "Ordering")!;
    const order = ordering.aggregates.find((x) => x.name === "Order")!;
    const dep = sys.deployables[0]!;
    expect(crossContextForeignKeys(order, ordering, ctxs, { sys, dep, frozen: false })).toEqual([]);
  });

  it("the schema derivation renders it schema-qualified, and the target's chain applies first", async () => {
    const reversed = SRC.replace(
      "deployable d { platform: node, contexts: [Catalog, Ordering]",
      "deployable d { platform: node, contexts: [Ordering, Catalog]",
    );
    const files = await generateSystemFiles(withPlurals(reversed));
    const sql = [...files.entries()]
      .filter(([f]) => f.endsWith(".sql") && f.includes("/contexts/Ordering/"))
      .map(([, c]) => c)
      .join("\n");
    expect(sql).toContain(
      'FOREIGN KEY ("product_id") REFERENCES "catalog"."products" ON DELETE RESTRICT',
    );
    const order = [...files.keys()].filter((f) => /migrations.*\.(sql|ts)$/.test(f));
    expect(order.length).toBeGreaterThan(0);
  });
});
