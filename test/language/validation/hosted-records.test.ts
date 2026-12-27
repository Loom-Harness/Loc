// Gate for D-WIRE-RECORDS (docs/decisions).
// A context a deployable hosts writes down the response record of every
// aggregate and part it holds, or takes `has handlers`
// (`loom.hosted-context-without-records`); nothing adds them to it.

import { describe, expect, it } from "vitest";
import type { ModelPatch } from "../../../src/diagnostics/contract.js";
import { applyPatches } from "../../../src/language/model-patch.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { validate } from "../../_helpers/versioned.js";

const CODE = "loom.hosted-context-without-records";

const sys = (header: string, members: string, rest = ""): string => `
system S {
  subdomain D { context Billing${header} { ${members} } }
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  ${rest}
}
language Domain { term Order { plural: Orders } term Line { plural: Lines } term Invoice { plural: Invoices } }
`;
const HOST =
  "deployable be { platform: node contexts: [Billing] dataSources: [st] serves: none port: 3000 }";
const ORDER =
  "aggregate Order has crud { code: string  contains lines: Line[]  entity Line { sku: string } }";
const INVOICE = "aggregate Invoice { total: int }";
const RECORDS =
  "response OrderResponse { code: string  lines: LineResponse[] }  response LineResponse { sku: string }";

const errors = async (source: string) =>
  (await validate(source)).diagnostics.filter((d) => d.severity === "error");

describe("loom.hosted-context-without-records", () => {
  it("names the context and every missing record, once", async () => {
    const [d, ...rest] = await errors(sys("", `${ORDER} ${INVOICE}`, HOST));
    expect(rest).toEqual([]);
    expect(d?.code).toBe(CODE);
    expect(d?.message).toContain("context 'Billing'");
    for (const name of ["OrderResponse", "LineResponse", "InvoiceResponse"])
      expect(d?.message).toContain(`'${name}'`);
  });

  it("takes records written by hand, a part's nested in its owner's", async () => {
    expect(await errors(sys("", `${ORDER} ${RECORDS}`, HOST))).toEqual([]);
  });

  it("still refuses a response record nested under any other field", async () => {
    const wrong = RECORDS.replace("lines: LineResponse[]", "code2: LineResponse");
    const codes = (await errors(sys("", `${ORDER} ${wrong}`, HOST))).map((d) => d.code);
    expect(codes).toContain("loom.transport-type-position");
  });

  it("asks nothing of a context no deployable hosts", async () => {
    const codes = (await errors(sys("", ORDER))).map((d) => d.code);
    expect(codes).not.toContain(CODE);
  });

  it.each([
    ["", " has handlers {"],
    [" has multitenancy", " has multitenancy, handlers {"],
    [" is timestamped", " is timestamped, has handlers {"],
  ])("fixes `context Billing%s` by adding `has handlers`", async (header, expected) => {
    const source = sys(header, ORDER, HOST);
    const hint = (await errors(source)).find((d) => d.code === CODE)?.fixHint;
    if (!hint || !("patch" in hint)) throw new Error("no fix");
    const fixed = await applyPatches(source, [hint.patch as ModelPatch]);
    expect(fixed.text).toContain(`context Billing${expected}`);
    expect((await errors(fixed.text)).map((d) => d.code)).not.toContain(CODE);
  });

  it("refuses a create form whose request record nobody wrote", async () => {
    const live = (records: string) =>
      sys(
        "",
        `${INVOICE.replace("aggregate Invoice", "aggregate Invoice has crud")} response InvoiceResponse { total: int } ${records}`,
        `ui Web { framework: phoenixLiveView  page New { route: "/new"  body: CreateForm { of: Invoice } } }
         deployable be { platform: elixir design: coreComponents contexts: [Billing] dataSources: [st] serves: none ui: Web port: 4000 }`,
      );
    const codes = async (records: string) => (await errors(live(records))).map((d) => d.code);
    // The form names an aggregate, which every ui refuses on its own account.
    expect(await codes("")).toEqual(["loom.create-form-no-create", "loom.ui-call-api-shaped"]);
    expect(await codes("command CreateInvoice { total: int }")).toEqual([
      "loom.ui-call-api-shaped",
    ]);
  });

  it("`has handlers` alone opens no route: the api lists them", async () => {
    const files = await generateSystemFiles(sys(" has handlers", ORDER, HOST));
    const contract = JSON.parse(files.get("contracts/be.openapi.json")!) as { paths: object };
    expect(Object.keys(contract.paths).filter((p) => /order/i.test(p))).toEqual([]);
    const routes = [...files].filter(
      ([p, text]) => p.startsWith("be/") && /["'`]\/orders/.test(text),
    );
    expect(routes.map(([p]) => p)).toEqual([]);
  });
});
