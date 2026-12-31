// `routes(of:)` over a context that writes its handlers itself: a handler is the
// route's when it bears the route's name AND acts on the route's aggregate.  A
// handler of the name that acts on another aggregate would run on a row the path does
// not name.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { unfoldMacro } from "../../src/api/refactor.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { asRoot } from "../_helpers/versioned.js";

const system = (handlers: string, routes = "", header = ""): string => `system S {
  subdomain Sales { context Ordering ${header} {
    aggregate Order {
      code: string
      closed: bool = false
      operation closeNow() { closed := true }
      operation ship() { closed := true }
    }
    aggregate Box {
      closed: bool = false
      operation shut() { closed := true }
    }
    ${handlers}
  } }
  api A has routes(of: Sales) { ${routes} }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable d { platform: node contexts: [Ordering] resources: [st] serves: A port: 3000 }
}
language Domain { term Order { plural: Orders } term Box { plural: Boxes } }
`;

const handler = (name: string, agg: string, op: string): string => `
    command ${name} { id: ${agg} id }
    commandHandler ${name}(cmd: ${name}) { let row = ${agg}.get(cmd.id)  row.${op}() }`;

/** The scaffold's own handlers as source, with `CloseNow` replaced by `closeNow`. */
async function written(closeNow: string, routes = ""): Promise<string> {
  const source = asRoot(system("", routes, "has handlers"));
  const result = await unfoldMacro(source, "handlers", "Ordering");
  if ("error" in result) throw new Error(result.error);
  let text = source.split("\n");
  for (const e of [...result.edits].sort((a, b) => b.range.start.line - a.range.start.line)) {
    const { start, end } = e.range;
    const head = text[start.line]!.slice(0, start.character);
    const tail = text[end.line]!.slice(end.character);
    text = [...text.slice(0, start.line), head + e.newText + tail, ...text.slice(end.line + 1)]
      .join("\n")
      .split("\n");
  }
  const all = text.join("\n");
  const own = /\n *command CloseNow \{[^}]*\}\n|\n *commandHandler CloseNow\([^{]*\{[^}]*\}\n/g;
  expect(all.match(own)).toHaveLength(2);
  return all.replace(own, "\n").replace("aggregate Box", `${closeNow}\n    aggregate Box`);
}

const errors = async (source: string): Promise<string[]> =>
  (await validate(source)).diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code}: ${d.message}`);

describe("routes(of:) and the handlers a context writes", () => {
  it("does not route an operation to a handler of its short name on another aggregate", async () => {
    const found = await errors(await written(handler("CloseNow", "Box", "shut")));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("loom.route-send-record: `has routes(of: …)` routes");
    expect(found[0]).toContain("no `command` or `query` record named 'CloseNowOrder'");
  });

  it("refuses a handler of the route's own name on another aggregate", async () => {
    const source = (await written(handler("CloseNow", "Order", "closeNow"))).replace(
      /command ShipOrder \{\s*id: Order id/,
      "command ShipOrder { id: Box id",
    );
    expect(await errors(source)).toContain(
      "loom.route-handler-mismatch: `has routes(of: …)` would route a request for one Order to " +
        "'Ordering.ShipOrder', whose `id` names a Box. Rename 'ShipOrder' and its handler, or " +
        "write the route for Order in the api.",
    );
  });

  const both = handler("CloseNow", "Order", "closeNow") + handler("CloseNowOrder", "Order", "ship");

  it("refuses to choose between two handlers that both act on the aggregate", async () => {
    const found = await errors(await written(both));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("loom.route-handler-mismatch: `has routes(of: …)` cannot tell");
    expect(found[0]).toContain('`route POST "/orders/{id}/close_now" send Ordering.CloseNowOrder`');
  });

  it("takes the one that no written route sends", async () => {
    const source = await written(both, 'route POST "/close/{id}" send Ordering.CloseNow');
    expect(await errors(source)).toEqual([]);
    const files = await generateSystemFiles(source);
    const { paths } = JSON.parse(files.get("contracts/d.openapi.json")!);
    expect(paths["/api/orders/{id}/close_now"].post.operationId).toBe("closeNowOrder");
    expect(paths["/api/close/{id}"].post.operationId).toBe("closeNow");
  });

  it("says what to do where a written handler is taken out", async () => {
    const found = await errors(await written(""));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Give 'Ordering' `has handlers`");
    expect(found[0]).toContain("write its routes out in place of `has routes`");
  });
});
