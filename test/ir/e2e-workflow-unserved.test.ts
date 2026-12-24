import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

// `api.<wf>.run(…)` and the instance reads call a workflow at its default path,
// so they are refused where the target's server does not mount that path.

const sys = (api: string) => `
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
  test e2e "run" against d { api.publishFlow.run({ name: "a" }) }
}`;

async function refusals(api: string): Promise<string[]> {
  const report = await validate(sys(api));
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

describe("a workflow call in `test e2e`", () => {
  it("is refused when the api writes the workflow's start at another path", async () => {
    expect(await refusals(`{ route POST "/flows/publish" send Flows.StartPublishFlow }`)).toEqual([
      "loom.e2e-unrouted-verb",
    ]);
  });

  it("is refused when the api serves other routes only", async () => {
    expect(await refusals(`{ route POST "/flows" send Flows.MakeFlow }`)).toEqual([
      "loom.e2e-unrouted-verb",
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
