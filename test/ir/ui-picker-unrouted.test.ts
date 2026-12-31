import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { validate } from "../_helpers/versioned.js";

// A form's `<X> id` picker lists X with `GET /<x>`, so a ui renders one only
// where the target serves that route.

const sys = (routes: string, body: string) =>
  bindUiApis(`
system S {
  subdomain B { context Flows has handlers {
    aggregate Flow has crud { name: string  derived display: string = name }
  } }
  subdomain A { context Runs has handlers {
    aggregate Run has crud { flow: Flows.Flow id  name: string  derived display: string = name
      operation move(to: Flows.Flow id) { flow := to } }
    workflow Rerun {
      run: Run id
      create(run: Run id, flow: Flows.Flow id) { run := run }
    }
  } }
  api RunApi has routes(of: A)
  api Engine { ${routes} }
  storage pg { type: postgres }
  resource st { for: Runs, kind: state, use: pg }
  resource st2 { for: Flows, kind: state, use: pg }
  ui Web { page P(id: Runs.Run id) { route: "/p/:id"  body: ${body} } }
  deployable d { platform: node contexts: [Runs, Flows] resources: [st, st2] serves: [RunApi, Engine] port: 8080 }
  deployable w { platform: web design: shadcn targets: d ui: Web port: 8081 }
}`);

const BY_ID = `route GET "/flow/{id}" send Flows.GetFlowById`;
const LIST = `${BY_ID}  route GET "/flow" send Flows.ListFlow`;

async function refused(routes: string, body: string): Promise<string[]> {
  const report = await validate(sys(routes, body));
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

describe("a form picker over an unrouted list", () => {
  it.each([
    "CreateForm { RunApi.createRun }",
    "OperationForm { RunApi.moveRun(id: id) }",
    "WorkflowForm { RunApi.startRerun }",
  ])("is refused in %s", async (body) => {
    expect(await refused(BY_ID, body)).toEqual(["loom.ui-aggregate-unserved"]);
  });

  it.each([
    "CreateForm { RunApi.createRun }",
    "OperationForm { RunApi.moveRun(id: id) }",
    "WorkflowForm { RunApi.startRerun }",
  ])("is admitted in %s where the api routes the list", async (body) => {
    expect(await refused(LIST, body)).toEqual([]);
  });

  it("judges the served context's aggregate where another backend's shares its name", async () => {
    const model = (routes: string) =>
      sys(routes, "CreateForm { RunApi.createRun }")
        .replace(
          "  api RunApi ",
          "  subdomain Z { context Others has handlers { aggregate Flow has crud { label: string  derived display: string = label } } }\n  api OtherApi has routes(of: Z)\n  api RunApi ",
        )
        .replace(
          "  deployable w ",
          `  resource st3 { for: Others, kind: state, use: pg }
  deployable d2 { platform: node contexts: [Others] resources: [st3] serves: OtherApi port: 8082 }
  deployable w `,
        );
    const errors = async (routes: string) =>
      (await validate(model(routes))).diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => d.code);
    expect(await errors(BY_ID)).toEqual(["loom.ui-aggregate-unserved"]);
    expect(await errors(LIST)).toEqual([]);
  });
});
