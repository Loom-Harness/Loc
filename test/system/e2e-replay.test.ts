// Which backends a `test e2e` block is replayed against.
//
// `renderE2EFile` replays each `test e2e … against <d>` on every backend that
// answers all of its calls, so that a behavioural divergence between backends
// shows up.  A backend that serves another api, or hosts other contexts, must
// not be picked: its suite would call routes it does not have.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

/** Two contexts on two backends: `api` hosts and serves the work orders. */
const SRC = `
system X {
  subdomain S {
    context A has handlers {
      aggregate WorkOrder is optimisticallyConcurrent, has crud { name: string  derived display: string = name }
    }
    context B has handlers {
      aggregate Bar is optimisticallyConcurrent, has crud { tag: string  derived display: string = tag }
    }
  }
  api WorkApi { route POST "/work_orders" send A.CreateWorkOrder  route GET "/work_orders/{id}" send A.GetWorkOrderById }
  api BarApi { route POST "/bars" send B.CreateBar }
  storage p { type: postgres }
  resource ra { for: A, kind: state, use: p }
  resource rb { for: B, kind: state, use: p }
  deployable api   { platform: node, contexts: [A], dataSources: [ra], port: 3000, serves: WorkApi
}
  deployable other { platform: node, contexts: [B], dataSources: [rb], port: 3002, serves: BarApi
}

  test e2e "create a work order" against api {
    let f = WorkApi.createWorkOrder(name: "x")
    let read = WorkApi.getWorkOrderById(id: f.id)
    expect(read.name).toBe("x")
  }
}

language Domain { term WorkOrder { plural: WorkOrders } term Bar { plural: Bars } }
`;

const replays = async (model: string): Promise<string[]> => {
  const files = await generateSystemFiles(model);
  const spec = files.get("e2e/X.e2e.test.ts")!;
  return [...spec.matchAll(/it\("create a work order against (\w+)"/g)].map((m) => m[1]!);
};

describe("e2e replay", () => {
  it("runs the block only on a backend that answers its calls", async () => {
    // Precisely `api`: asserting only "does not contain other" would pass on a
    // spec with no test in it at all.
    expect(await replays(SRC)).toEqual(["api"]);
  });
});
