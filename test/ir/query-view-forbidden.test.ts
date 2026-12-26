// `QueryView { … forbidden: … }` renders on React with the shadcn pack and is
// refused on every frozen ui target.  What it shows on a 403 is read on the
// built page (`test/behavioral/history-ui.mjs`).

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { validate } from "../_helpers/versioned.js";

const system = (arms: string, web: string): string =>
  bindUiApis(`
system Shop {
  subdomain Sales { context Ordering has handlers {
    aggregate Order has crud { code: string }
  } }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource state { for: Ordering, kind: state, use: primary }
  ui Web { page P(id: string) { route: "/p/:id"
    body: QueryView { of: SalesApi.getOrderById(id: id), ${arms} data: o => Text { o.code } } } }
  deployable api { platform: node contexts: [Ordering] dataSources: [state] serves: SalesApi port: 3000 }
  deployable web { ${web} targets: api ui: Web port: 3001 }
}
language Domain { term Order { plural: Orders } }`);

const SHADCN = "platform: web design: shadcn";
/** The refusals that name the arm. */
const refusals = async (src: string): Promise<string[]> =>
  (await validate(src)).diagnostics
    .filter(
      (d) => d.code === "loom.target-frozen-unsupported" && d.message.includes("`forbidden:`"),
    )
    .map((d) => d.severity);

describe("the `forbidden:` arm of a QueryView", () => {
  it.each([
    ["markup", 'forbidden: Text { "No" },'],
    ["nothing", "forbidden: null,"],
  ])("takes %s on React with shadcn", async (_what, arm) => {
    const errors = (await validate(system(arm, SHADCN))).diagnostics.filter(
      (d) => d.severity === "error",
    );
    expect(errors.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  });

  it.each([
    ["design pack", "platform: web design: mantine"],
    ["Vue pack", "platform: web design: vuetify"],
    ["frontend platform", "platform: feliz"],
  ])("is refused on a frozen %s, and only where it is written", async (_what, web) => {
    expect(await refusals(system("forbidden: null,", web))).toContain("error");
    expect(await refusals(system("", web))).toEqual([]);
  });
});
