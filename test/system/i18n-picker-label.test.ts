// The label of an `X id` field shown as a picker names the record, not its id.
// The live React app reads its own catalog key for it; a frozen frontend keeps
// the field's text, so the system catalog carries whichever keys the ui's
// frontends read.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";

// A frozen pack's page names the aggregate; a page no frozen pack renders calls the api.
const system = (designs: string[]) =>
  bindUiApis(`
system S {
  subdomain D { context C has handlers {
    valueObject Row { customerId: Customer id  qty: int }
    aggregate Customer has crud { name: string  derived display: string = name }
    aggregate Order has crud {
      code: string  customerId: Customer id  buyer: Customer id  rows: Row[]
      derived display: string = code
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui W { page New { route: "/new" title: "New" body: Stack { Text { "New order" }, CreateForm { ${designs.includes("mantine") ? "of: Order" : "A.createOrder"} } } } }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  ${designs
    .map(
      (d, i) =>
        `deployable web${i} { platform: web design: ${d} targets: api ui: W port: ${3001 + i} }`,
    )
    .join("\n  ")}
}
language Domain {
  term Order { plural: Orders }
  term Customer { plural: Customers }
}`);

/** The entries that label a reference field, of the system or one app. */
async function labels(designs: string[], file = "contracts/messages.en.json") {
  const files = await generateSystemFiles(system(designs));
  const catalog = JSON.parse(files.get(file)!) as Record<string, string>;
  return Object.fromEntries(
    Object.entries(catalog).filter(([k]) => /\.(field|picker)\.(customerId|buyer)$/.test(k)),
  );
}

const PICKERS = { "C.Order.picker.customerId": "Customer", "C.Row.picker.customerId": "Customer" };
const FIELDS = {
  "C.Order.field.customerId": "Customer Id",
  "C.Row.field.customerId": "Customer Id",
};
// A name with no "Id" to drop has one text.
const BUYER = { "C.Order.field.buyer": "Buyer" };

describe("the label of a reference picker", () => {
  it("drops the Id on the live React app", async () => {
    expect(await labels(["shadcn"])).toEqual({ ...PICKERS, ...BUYER });
    expect(await labels(["shadcn"], "web0/src/locales/en.json")).toEqual({ ...PICKERS, ...BUYER });
  });

  it("keeps the field's text on a frozen pack", async () => {
    expect(await labels(["mantine"])).toEqual({ ...FIELDS, ...BUYER });
    expect(await labels(["mantine"], "web0/src/locales/en.json")).toEqual({ ...FIELDS, ...BUYER });
  });

  it("carries both texts for a ui both render", async () => {
    expect(await labels(["shadcn", "mantine"])).toEqual({ ...PICKERS, ...FIELDS, ...BUYER });
  });
});
