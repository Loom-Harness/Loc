// A ui's `api` binding may take the name of the api it binds
// (`api SalesApi: SalesApi`): its operations type as they do under any other
// name.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";

const model = (binding: string) =>
  bindUiApis(`
system S {
  subdomain D { context C has handlers {
    aggregate Item has crud { n: int  operation bump() { n := n + 1 } }
  } }
  ui W has scaffold(subdomains: [D], api: [SalesApi]) { api ${binding}: SalesApi }
  api SalesApi has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: SalesApi port: 4000 }
  deployable w { platform: web design: shadcn targets: d ui: W { ${binding}: d } port: 3000 }
}`);

async function refusals(src: string): Promise<(string | undefined)[]> {
  const { model: ast, errors } = await parseString(src, { validate: true });
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(ast)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code);
}

describe("a ui api binding named like its api", () => {
  it.each(["Handle", "SalesApi"])("binding `%s`: scaffolded pages type", async (binding) => {
    expect(await refusals(model(binding))).toEqual([]);
  });
});
