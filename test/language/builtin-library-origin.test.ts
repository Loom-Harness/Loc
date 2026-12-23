import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

// The built-in declarations (`DeadLetter`, …) are built once per process and
// shared by every model.  Their first use can come from inside a macro
// expansion (`handlers` lists the declarations its context sees), and a node
// built there is stamped with that macro's call site.  A stamp on a shared node
// would trace every later model to the first one's source.
//
// Runs in the `mocked` project (vitest.config.ts): the file needs a fresh
// module graph, or an earlier file could have built the libraries already.

const MODEL = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      event OrderPlaced { order: Order id }
      channel Feed { carries: OrderPlaced  delivery: queue  retention: work }
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
      workflow Acknowledge { on(e: OrderPlaced) { send CreateOrderCommand { code: "again" } } }
    }
  }
  api SalesApi has routes(of: Sales)
  storage db { type: postgres }
  resource ordersState { for: Orders, kind: state, use: db }
  deployable shop {
    platform: node
    contexts: [Orders]
    dataSources: [ordersState]
    serves: SalesApi
    port: 3000
  }
}
`;

describe("built-in declarations carry no model's origin", () => {
  it("a second model's source map names only its own source", async () => {
    const sources: string[][] = [];
    for (let i = 0; i < 2; i++) {
      const files = await generateSystemFiles(MODEL, { sourcemap: true });
      expect([...files.keys()].filter((f) => /deadLetter/.test(f)).length).toBeGreaterThan(0);
      sources.push(JSON.parse(files.get("debug/sourcemap.json")!).sources);
    }
    expect(sources[0]).toHaveLength(1);
    expect(sources[1]).toHaveLength(1);
    expect(sources[1]).not.toEqual(sources[0]);
  });
});
