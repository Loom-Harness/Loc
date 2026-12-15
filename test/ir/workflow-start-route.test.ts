// A workflow whose `create` takes its parameters positionally catches an
// implicit `Start<W>` record.  A route sends it at `POST /workflows/<w>`, where
// the workflow's command route answers on every target, so the route claims no
// slot of its own; sent anywhere else, the route starts the workflow (on the
// reference backend; a frozen one refuses it).  `scaffoldApi` writes the route
// for every positional start.
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { implicitStartRecords, sentRecord } from "../../src/ir/plan/command-bus.js";
import { mountedSurfaceView } from "../../src/ir/plan/derived-surface.js";
import { workflowRequestParams } from "../../src/ir/plan/workflow-request.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const system = (api: string, create = "create(item: Item id, to: string) { item := item }") => `
system S {
  subdomain Core {
    context C with scaffoldHandlers {
      aggregate Item { label: string  create(label: string) { label := label } }
      repository Items for Item {}
      workflow Relabel { item: Item id  ${create} }
    }
  }
  ${api}
  storage Db { type: postgres }
  resource cState { for: C, kind: state, use: Db }
  deployable B { platform: node  contexts: [C]  serves: [A]  dataSources: [cState] }
}`;

async function enriched(source: string) {
  const { model } = await parseString(source, { validate: false });
  return enrichLoomModel(lowerModel(model));
}

async function errors(source: string): Promise<string[]> {
  return validateLoomModel(await enriched(source))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

const ctxOf = async (source: string) => {
  const sys = (await enriched(source)).systems[0]!;
  return sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === "C")!;
};

describe("the implicit Start<W> record", () => {
  it("is the positional create's parameters, in order", async () => {
    const ctx = await ctxOf(system("api A with scaffoldApi(of: Core)"));
    const record = sentRecord(ctx, "StartRelabel");
    expect(record?.kind).toBe("command");
    expect(record?.fields.map((f) => f.name)).toEqual(["item", "to"]);
  });

  it("does not exist for a create that catches its own record", async () => {
    const own = system(
      "api A with scaffoldApi(of: Core)",
      "create(cmd: Go) { }  }\n      command Go { item: Item id",
    );
    expect(implicitStartRecords(await ctxOf(own))).toEqual([]);
  });

  it("is routed at the workflow's command route path", async () => {
    const at = system(
      'api A with scaffoldApi(of: Core) { route POST "/workflows/relabel" send C.StartRelabel }',
    );
    expect(await errors(at)).toEqual([]);
  });

  it("starts the workflow anywhere else on the reference backend, and is refused on a frozen one", async () => {
    const elsewhere = system(
      'api A with scaffoldApi(of: Core) { route POST "/go" send C.StartRelabel }',
    );
    expect(await errors(elsewhere)).toEqual([]);
    expect(await errors(elsewhere.replace("platform: node", "platform: dotnet"))).toEqual([
      "loom.target-frozen-unsupported",
    ]);
  });

  it("is routed by scaffoldApi, and the route claims no derived slot", async () => {
    const model = await enriched(system("api A with scaffoldApi(of: Core)"));
    const m = model.systems[0]!;
    const api = m.apis.find((a) => a.name === "A")!;
    const start = api.routes.find(
      (r) => r.binding.kind === "send" && r.binding.record === "StartRelabel",
    );
    expect(start && `${start.method} ${start.path}`).toBe("POST /workflows/relabel");
    expect(validateLoomModel(model).filter((d) => d.severity === "error")).toEqual([]);
    const d = m.deployables.find((x) => x.name === "B")!;
    const contexts = m.subdomains.flatMap((s) => s.contexts);
    const [view] = mountedSurfaceView(d, m, contexts);
    expect(view!.explicitRouteSlots).not.toContain("post /api/workflows/relabel");
    expect(view!.explicitRouteSlots).not.toContain("post /workflows/relabel");
  });
});

describe("a workflow start that catches a declared command record", () => {
  const own = (api: string) =>
    system(api, "create(cmd: Go) { }  }\n      command Go { item: Item id  to: string");

  it("is routed at the workflow's command route path, which answers it", async () => {
    const at = own(
      'api A with scaffoldApi(of: Core) { route POST "/workflows/relabel" send C.Go }',
    );
    expect(await errors(at)).toEqual([]);
  });

  it("starts the workflow anywhere else on the reference backend, and is refused on a frozen one", async () => {
    const elsewhere = own('api A with scaffoldApi(of: Core) { route POST "/go" send C.Go }');
    expect(await errors(elsewhere)).toEqual([]);
    expect(await errors(elsewhere.replace("platform: node", "platform: dotnet"))).toEqual([
      "loom.target-frozen-unsupported",
    ]);
  });

  it("is routed by scaffoldApi at the command route path", async () => {
    const model = await enriched(own("api A with scaffoldApi(of: Core)"));
    const api = model.systems[0]!.apis.find((a) => a.name === "A")!;
    const start = api.routes.find((r) => r.binding.kind === "send" && r.binding.record === "Go");
    expect(start && `${start.method} ${start.path}`).toBe("POST /workflows/relabel");
    expect(validateLoomModel(model).filter((d) => d.severity === "error")).toEqual([]);
  });

  it("is a flat body: the record's fields, with no key around them", async () => {
    const ctx = await ctxOf(own("api A with scaffoldApi(of: Core)"));
    const wf = ctx.workflows.find((w) => w.name === "Relabel")!;
    expect(wf.params.map((p) => p.name)).toEqual(["cmd"]);
    expect(workflowRequestParams(wf, ctx).map((p) => p.name)).toEqual(["item", "to"]);
  });
});
