// A name `scaffoldHandlers` would generate that an authored declaration holds
// is an error naming both declarations — never a silent skip.  The scaffold
// emits nothing under the contested name, and `scaffoldApi` emits no route to
// it, so the authored declaration keeps its name and the rest of the surface
// is intact.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isApi, isCommandHandler } from "../../src/language/generated/ast.js";
import { parseString } from "../_helpers/parse.js";

const model = (authored: string): string => `
  system Shop {
    subdomain Sales {
      context Ordering with scaffoldHandlers {
        aggregate Order { status: string  operation ship() { status := "shipped" } }
        repository Orders for Order { }
        ${authored}
      }
    }
    api SalesApi with scaffoldApi(of: Sales)
    storage pg { type: postgres }
    resource st { for: Ordering, kind: state, use: pg }
    deployable api { platform: node, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
  }
`;

const taken = (errors: readonly string[]): string[] =>
  errors.filter((e) => e.includes("loom.scaffold-name-taken") || e.includes("already declared"));

describe("loom.scaffold-name-taken", () => {
  it("names the authored declaration and the scaffold target for a record", async () => {
    const { errors } = await parseString(model("command ShipOrder { id: Order id }"));
    const hits = taken(errors);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("command 'ShipOrder'");
    expect(hits[0]).toContain("the handler for operation 'ship' of Order");
  });

  it("names the authored handler holding a handler name", async () => {
    const { errors } = await parseString(
      model(`
        command Dispatch { id: Order id }
        commandHandler ShipOrder(cmd: Dispatch) { let o = Orders.get(cmd.id)  o.ship() }`),
    );
    expect(taken(errors).join("\n")).toContain("commandHandler 'ShipOrder'");
  });

  it("leaves the authored declaration its name and routes nothing to it", async () => {
    const { model: ast } = await parseString(model("command ShipOrder { id: Order id }"), {
      validate: false,
    });
    const handlers = [...AstUtils.streamAllContents(ast)].filter(isCommandHandler);
    expect(handlers.map((h) => h.name)).not.toContain("ShipOrder");
    const api = [...AstUtils.streamAllContents(ast)].find(isApi)!;
    expect(api.routes.map((r) => r.path)).not.toContain('"/orders/{id}/ship"');
  });

  it("is quiet when no authored name collides", async () => {
    const { errors } = await parseString(model("command Dispatch { id: Order id }"));
    expect(taken(errors)).toEqual([]);
  });
});
