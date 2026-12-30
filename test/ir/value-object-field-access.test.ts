// `internal` / `secret` on a value object's field: the live targets leave the
// field off every wire (pinned at runtime by
// `test/fixtures/corpus/value-object-secret.ddd` and
// `test/behavioral/leaks/value-object-secret.ddd`), and
// `loom.mask-value-object-field` refuses the model where it cannot be.
//
// The generated-text assertions here are what no booted tier observes: the
// published contract's `writeOnly`, the optional member of the client schema,
// and the scaffolded page not reading the field.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

interface Opts {
  modifier?: string;
  platform?: string;
  framework?: string;
  body?: string;
}

const SYS = ({
  modifier = "secret",
  platform = "node",
  framework = "react",
  body = "",
}: Opts = {}): string =>
  bindUiApis(`
system S {
  subdomain Sales {
    context Orders has handlers {
      valueObject Contact { city: string  phone: string ${modifier} }
      aggregate Order has crud { code: string  contact: Contact }
      ${body}
    }
  }
  api A has routes(of: Sales)
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  ui Web has pages(of: [A]), home { framework: ${framework}  }
  deployable d { platform: ${platform}  contexts: [Orders]  dataSources: [s]  serves: A  port: 3000 }
  deployable w { platform: web  design: ${framework === "react" ? "shadcn" : "shadcnVue"}  targets: d  ui: Web  port: 3001 }
}
language Domain { term Order { plural: Orders } }
`);

async function refusals(opts: Opts, code = "loom.mask-value-object-field"): Promise<string[]> {
  const { model } = await parseString(SYS(opts), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === code)
    .map((d) => d.message);
}

describe("loom.mask-value-object-field", () => {
  it("admits a secret value object field on node with a react ui", async () => {
    expect(await refusals({})).toEqual([]);
  });

  it("refuses it on a frozen backend", async () => {
    const found = await refusals({ platform: "python" }, "loom.target-frozen-unsupported");
    expect(found.join("\n")).toContain("value object 'Orders.Contact' field 'phone'");
  });

  it("refuses it under a frozen ui framework", async () => {
    const found = await refusals({ framework: "vue" }, "loom.target-frozen-unsupported");
    expect(found.join("\n")).toContain("value object 'Orders.Contact' field 'phone'");
  });

  it("refuses an event that carries the value object", async () => {
    const found = await refusals({ body: "event Moved { to: Contact? }" });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("event 'Moved' field 'to'");
  });

  it("refuses it in an event and a workflow's state of another context", async () => {
    const found = async (contact: string) => {
      const source = SYS().replace(
        "  api A has routes(of: Sales)",
        `  subdomain Pub { context Desk {
      aggregate Row is optimisticallyConcurrent { n: int }
      event Seen { row: Row id  who: ${contact} }
      workflow Watch { row: Row id  last: ${contact}?  create(e: Seen) by e.row { last := e.who } }
    } }
  api A has routes(of: Sales)`,
      );
      const { model } = await parseString(source, { validate: false });
      return validateLoomModel(enrichLoomModel(lowerModel(model)))
        .filter((d) => d.code === "loom.mask-value-object-field")
        .map((d) => d.message);
    };
    const refused = await found("Orders.Contact");
    expect(refused).toHaveLength(2);
    expect(refused.join("\n")).toContain("event 'Seen' field 'who'");
    expect(await found("string")).toEqual([]);
  });

  it("refuses an event that carries it through a payload record", async () => {
    const found = await refusals({
      body: "payload Card { who: Contact }  event Moved { card: Card[] }",
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("event 'Moved' field 'card'");
  });

  it("refuses an internal field a client would supply, and not a server-built one", async () => {
    const supplied = await refusals({ modifier: "internal" });
    expect(supplied.join("\n")).toContain("takes from a client");
    const built = await refusals({
      modifier: "secret",
      body: `valueObject Seal { note: string  ref: string internal }
             aggregate Box has crud { seal: Seal? managed }`,
    });
    expect(built).toEqual([]);
  });

  it("refuses a call into another deployable's api with the value object", async () => {
    const source = SYS()
      .replace(
        "deployable w {",
        `resource sales { for: Billing, kind: api, use: A }
  deployable e { platform: node  contexts: [Billing]  dataSources: [sales, b]  port: 3002 }
  deployable w {`,
      )
      .replace(
        "  api A has routes(of: Sales)",
        `  subdomain Money { context Billing { aggregate Invoice is optimisticallyConcurrent { n: int } } }
  api A has routes(of: Sales)
  resource b { for: Billing, kind: state, use: pg }`,
      );
    const { model } = await parseString(source, { validate: false });
    const messages = validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.code === "loom.mask-value-object-field")
      .map((d) => d.message);
    expect(messages.join("\n")).toContain("calls another deployable through 'sales'");
  });
});

describe("a value object's hidden fields in what is generated", () => {
  it("marks a secret field writeOnly in the contract and optional in the client schema", async () => {
    const files = await generateSystemFiles(SYS());
    const doc = JSON.parse(files.get("contracts/d.openapi.json")!);
    expect(doc.components.schemas.Contact.properties.phone.writeOnly).toBe(true);
    expect(files.get("w/src/api/order.ts")).toContain("phone: z.string().optional(),");
  });

  it("does not read the field on a scaffolded page", async () => {
    const files = await generateSystemFiles(SYS());
    const detail = files.get("w/src/pages/orders/detail.tsx")!;
    expect(detail).toContain("data.contact.city");
    expect(detail).not.toContain("data.contact.phone");
  });

  it("leaves an internal field out of the contract and the client", async () => {
    const files = await generateSystemFiles(
      SYS({
        body: `valueObject Seal { note: string  ref: string internal }
               aggregate Box has crud { seal: Seal? managed }`,
      }),
    );
    const doc = JSON.parse(files.get("contracts/d.openapi.json")!);
    expect(Object.keys(doc.components.schemas.Seal.properties)).toEqual(["note"]);
    expect(files.get("w/src/api/box.ts")).not.toContain("ref:");
  });
});
