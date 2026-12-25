import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

// Which whole records a route may read off a request.  What a route does with
// an admitted one is the `handler-record-body` corpus fixture's.

const sys = (decls: string, route: string) => `
system S {
  subdomain M { context C has handlers {
    aggregate Item has crud { name: string }
    event Renamed { item: Item id }
    payload Rename { item: Item id  name: string }
    payload Clear { item: Item id }
    ${decls}
  } }
  api A has routes(of: M) {
    ${route}
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`;

// A handler takes one request record, whose fields hold no other record, so the
// whole records a route reads are a workflow create's parameters.
const handler = (type: string) =>
  `workflow On { create(e: ${type}, note: string) { precondition note != "" } }`;
const POST = `route POST "/on" send C.StartOn`;

/** What a create over an event is refused for beside its route. */
const OF_THE_CREATE = new Set([
  "loom.workflow-create-event-param",
  "loom.workflow-event-create-without-by",
]);

async function refusals(src: string): Promise<string[]> {
  const report = await validate(src);
  return report.diagnostics
    .filter((d) => d.severity === "error" && !OF_THE_CREATE.has(d.code ?? ""))
    .map((d) => `${d.code}: ${d.message}`);
}

describe("loom.route-param-undecodable", () => {
  it.each(["Rename", "Rename[]", "Rename?"])("admits a payload record body: %s", async (type) => {
    expect(await refusals(sys(handler(type), POST))).toEqual([]);
  });

  it("admits a union of records and scalars", async () => {
    const decls = `payload Edit = Rename or Clear or int
    ${handler("Edit")}`;
    expect(await refusals(sys(decls, POST))).toEqual([]);
  });

  it.each([
    ["an event", handler("Renamed")],
    ["a list of events", handler("Renamed[]")],
    ["a union with an event arm", `payload Edit = Renamed or Clear\n    ${handler("Edit")}`],
  ])("refuses %s", async (_what, decls) => {
    const got = await refusals(sys(decls, POST));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/^loom\.route-param-undecodable: .*an event/);
  });

  it("refuses a union with an aggregate arm", async () => {
    const decls = `payload Edit = Item or Clear\n    ${handler("Edit")}`;
    const got = await refusals(sys(decls, POST));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/^loom\.route-param-undecodable: .*variant 'Item'/);
  });

  it.each([
    ["a part-holding response projection", handler("BoxResponse")],
    [
      "a union arm holding a list of records",
      `payload Edit = Rename[] or Clear\n    ${handler("Edit")}`,
    ],
  ])("refuses %s", async (_what, decls) => {
    const got = await refusals(
      sys(
        `aggregate Box has crud { contains lines: Line[]  entity Line { sku: string } }
    ${decls}`,
        POST,
      ),
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("loom.route-param-undecodable");
  });

  it.each([
    ["the query string", `route GET "/on" send C.StartOn`, "query"],
    ["the path", `route POST "/on/{e}" send C.StartOn`, "path"],
  ])("refuses a record on %s", async (_what, route, from) => {
    const got = await refusals(sys(handler("Rename"), route));
    expect(got).toHaveLength(1);
    expect(got[0]).toContain(`from the ${from}`);
  });
});
