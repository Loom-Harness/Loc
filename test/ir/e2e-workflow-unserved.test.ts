import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

// A workflow is started through the operation of the route that sends its start
// record, wherever the api writes that route, and only there.

const START = `Engine.startPublishFlow(name: "a")`;
const sys = (api: string, call: string) => `
system S {
  subdomain M { context Flows has handlers {
    aggregate Flow has crud { name: string }
    command MakeFlow { name: string }
    commandHandler MakeIt(cmd: MakeFlow) requires true { let f = Flow.create(name: cmd.name) }
    workflow publishFlow {
      name: string
      create(name: string) { send MakeFlow { name: name } }
    }
  } }
  api Engine ${api}
  storage pg { type: postgres }
  resource st { for: Flows, kind: state, use: pg }
  deployable d { platform: node contexts: [Flows] dataSources: [st] serves: Engine port: 8080 }
  test e2e "run" against d { ${call} }
}`;

async function refusals(api: string, call = START): Promise<string[]> {
  const report = await validate(sys(api, call));
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

describe("a workflow call in `test e2e`", () => {
  it("is named after the workflow where the api writes the start at another path", async () => {
    const api = `{ route POST "/flows/publish" send Flows.StartPublishFlow }`;
    expect(await refusals(api, `Engine.publishFlow(name: "a")`)).toEqual([]);
    expect(await refusals(api)).toEqual(["loom.e2e-unknown-operation"]);
  });

  it("is refused when the api serves other routes only", async () => {
    expect(await refusals(`{ route POST "/flows" send Flows.MakeFlow }`)).toEqual([
      "loom.e2e-unknown-operation",
    ]);
  });

  it("is admitted where the api writes the default path", async () => {
    expect(
      await refusals(`{ route POST "/workflows/publish_flow" send Flows.StartPublishFlow }`),
    ).toEqual([]);
  });

  it("is admitted where the api routes the subdomain", async () => {
    expect(await refusals("has routes(of: M) {}")).toEqual([]);
  });
});
