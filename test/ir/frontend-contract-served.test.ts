import { describe, expect, it } from "vitest";
import { buildFrontendContract } from "../../src/ir/contract/frontend-contract.js";
import { buildLoomModel } from "../_helpers/index.js";
import { theSystem } from "../_helpers/system-view.js";

// The frontend contract lists the operations the apis serve (the list read under
// the id the contract carries, `all<Agg>`): an api that writes
// its routes leaves the rest of a context's declared surface out.

const sys = (api: string) => `
system S {
  subdomain M { context Flows has handlers {
    aggregate Flow has crud { name: string }
  } }
  api Engine ${api}
  storage pg { type: postgres }
  resource st { for: Flows, kind: state, use: pg }
  deployable d { platform: node contexts: [Flows] dataSources: [st] serves: Engine port: 8080 }
}`;

async function ids(api: string): Promise<string[]> {
  const model = await buildLoomModel(sys(api));
  return buildFrontendContract(model, theSystem(model)).wire.operations.map((o) => o.id);
}

describe("frontend contract operations", () => {
  it("leaves out what a hand-written api does not route", async () => {
    expect(await ids(`{ route GET "/flow/{id}" send Flows.GetFlowByIdQuery }`)).toEqual([
      "getFlowById",
    ]);
  });

  it("keeps the list read a written route names at its own path", async () => {
    expect(await ids(`{ route GET "/flow" -> Flows.ListFlow }`)).toEqual(["allFlow"]);
  });

  it("keeps every operation under `has routes(of: …)`", async () => {
    expect(await ids("has routes(of: M) {}")).toHaveLength(5);
  });
});
