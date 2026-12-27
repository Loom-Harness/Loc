import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

// The served OpenAPI document names a routed operation by the handler its route
// reaches, so a deployable refuses a second route onto one handler.

const CODE = "loom.route-operation-duplicate";

const sys = (routes: string, members = "") => `
system S {
  subdomain M { context C has handlers {
    aggregate Foo has crud { name: string  operation settle() { name := "x" } }
    ${members}
  } }
  api A has routes(of: M) {
    ${routes}
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`;

async function errors(routes: string, members = ""): Promise<string[]> {
  const report = await validate(sys(routes, members));
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

describe("two routes onto one handler", () => {
  it("is refused when a written route repeats the handler a spliced route reaches", async () => {
    expect(await errors(`route POST "/settle/{id}" send C.SettleFoo`)).toEqual([CODE]);
  });

  it("is not reported for a route written where the splice already puts it", async () => {
    expect(await errors(`route POST "/foo/{id}/settle" send C.SettleFoo`)).not.toContain(CODE);
  });
});

describe("an operation named like a workflow's start", () => {
  const twice = `workflow Twice { create(fooId: Foo id) { let f = Foo.get(fooId) } }`;

  it("is refused when a routed handler takes the start's name", async () => {
    const handler = `command Poke { fooId: Foo id }
    commandHandler StartTwice(p: Poke) { let f = Foo.get(p.fooId) }`;
    expect(await errors(`route POST "/x/{fooId}" send C.Poke`, `${twice}\n${handler}`)).toEqual([
      CODE,
    ]);
  });

  it("is not reported for a route of the start's own at another path, named by the workflow", async () => {
    expect(await errors(`route POST "/twice" send C.StartTwice`, twice)).toEqual([]);
  });

  it("is refused when a workflow called like its command has a second route", async () => {
    const wf = `command Settle { fooId: Foo id }
    workflow settle { create(c: Settle) { let f = Foo.get(c.fooId) } }`;
    const report = await validate(sys(`route POST "/settle" send C.Settle`, wf));
    const found = report.diagnostics.filter((d) => d.severity === "error");
    expect(found.map((d) => d.code)).toEqual([CODE]);
    expect(found[0]!.message).toContain("workflow 'C.settle' at its own path");
  });

  it("leaves the start's own route alone, written or spliced", async () => {
    expect(await errors("", twice)).toEqual([]);
    expect(await errors(`route POST "/workflows/twice" send C.StartTwice`, twice)).toEqual([]);
  });
});
