// `OperationForm` reads `of:`/`op:`, a record's operation or an api operation.
// Any other shape renders no form, so it is a `parse` error rather than a
// generate-time warning.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { buildLoomModel } from "../_helpers/index.js";

const source = (form: string): string =>
  bindUiApis(`
system S {
  subdomain Sales {
    context C has handlers {
      aggregate Order has crud { code: string  operation ship(at: string) { code := at } }
    }
  }
  api A has routes(of: Sales)
  ui W { page P(id: Order id) { route: "/o/:id"  body: ${form} } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  deployable web { platform: web design: shadcn targets: api ui: W port: 3001 }
}
language Domain { term Order { plural: Orders } }
`);

const refused = async (form: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(source(form)))
    .filter((d) => d.code === "loom.page-primitive-arg-invalid")
    .map((d) => d.message);

describe("OperationForm's argument shape", () => {
  it("refuses an operation named inside `of:`", async () => {
    const hits = await refused("OperationForm { of: Order.ship }");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("`of: <Aggregate>, op: <operation>`");
  });

  it("refuses `of:` without `op:`", async () => {
    expect(await refused("OperationForm { of: Order }")).toHaveLength(1);
  });

  it("accepts `of:` with `op:`", async () => {
    expect(await refused("OperationForm { of: Order, op: ship }")).toEqual([]);
  });
});
