// `InstanceView { of: <Api>.get<Workflow>Instance(id: …) }`: one labelled row
// per state field, on React with the shadcn pack.
//
// The `instance-view-ui` behavioural fixture reads the rendered page.  These
// are the spellings it cannot reach: node does not store a value object in a
// workflow's state, so `Money` and nested fields never load there, and
// the catalog entries behind each label have no rendered effect in English.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { validate } from "../../_helpers/versioned.js";

const system = (body: string, design = "shadcn") =>
  bindUiApis(`
system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum ShipStatus { Packed, Shipped }
      valueObject Address { street: string  city: string? }
      aggregate Order is optimisticallyConcurrent, has crud { code: string  derived display: string = code }
      workflow Ship {
        order: Order id
        status: ShipStatus
        total: Money
        refund: Money?
        dest: Address
        returnTo: Address?
        parent: Order id?
        startedOn: datetime
        tags: string[]
        create(o: Order id, s: ShipStatus, t: Money, d: Address) {
          order := o  status := s  total := t  dest := d  startedOn := now()
        }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource orderState { for: Orders, kind: state, use: primary }
  deployable api { platform: node, contexts: [Orders], resources: [orderState], serves: SalesApi, port: 3000 }
  ui Web { page P(id: string) { route: "/p/:id" body: ${body} } }
  deployable web { platform: web, design: ${design}, targets: api, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } term Ship { plural: Ships } }`);

const VIEW = "InstanceView { of: SalesApi.getShipInstance(id: id) }";

const codes = async (src: string): Promise<(string | undefined)[]> =>
  (await validate(src)).diagnostics.filter((d) => d.severity === "error").map((d) => d.code);

/** The markup of the row `field`, up to the next row of the same level. */
const row = (page: string, field: string): string =>
  page.split('data-testid="ship-instance-').find((s) => s.startsWith(`${field}"`)) ?? "";

describe("InstanceView on React with shadcn", () => {
  it("shows each state field with its type's rendering", async () => {
    const files = await generateSystemFiles(system(VIEW));
    const page = files.get("web/src/pages/p.tsx") ?? "";
    expect(row(page, "order")).toContain("<RefLabel path=");
    expect(row(page, "status")).toContain("{ shipStatusLabel(getShipInstance.data.status) }");
    expect(row(page, "total")).toContain("currency={ getShipInstance.data.total.currency }");
    expect(row(page, "started_on")).toContain("<DateTimeValue");
    expect(row(page, "dest-street")).toContain("getShipInstance.data.dest.street");
  });

  it("guards every read a field may lack, and shows a dash for it", async () => {
    const page = (await generateSystemFiles(system(VIEW))).get("web/src/pages/p.tsx") ?? "";
    for (const [field, read] of [
      ["refund", "refund"],
      ["return_to", "returnTo"],
      ["parent", "parent"],
      ["dest-city", "dest.city"],
    ] as const) {
      expect(page, field).toContain(`{getShipInstance.data.${read} != null ? (`);
    }
    expect(page.match(/<span>—<\/span>/g)?.length).toBe(5);
  });

  it("shows no row for a list field", async () => {
    const page = (await generateSystemFiles(system(VIEW))).get("web/src/pages/p.tsx") ?? "";
    expect(page).not.toContain("ship-instance-tags");
  });

  it("catalogues every text it translates", async () => {
    const files = await generateSystemFiles(system(VIEW));
    const page = files.get("web/src/pages/p.tsx") ?? "";
    const catalog = JSON.parse(files.get("web/src/locales/en.json") ?? "{}");
    const keys = [...page.matchAll(/\bt\("([^"]+)"/g)].map((m) => m[1] as string);
    expect(keys.length).toBeGreaterThan(8);
    expect(keys.filter((k) => !(k in catalog))).toEqual([]);
  });

  it("keeps an authored testid", async () => {
    const page =
      (await generateSystemFiles(system(VIEW.replace(" }", ', testid: "shipment" }')))).get(
        "web/src/pages/p.tsx",
      ) ?? "";
    expect(page).toContain('<Card data-testid="shipment">');
    expect(page).toContain('data-testid="shipment-status"');
  });
});

describe("what InstanceView refuses", () => {
  it("accepts the scaffolded instance read", async () => {
    expect(await codes(system(VIEW))).toEqual([]);
  });

  it.each([
    ["the list of instances", "InstanceView { of: SalesApi.listShipInstances() }"],
    ["an aggregate read", "InstanceView { of: SalesApi.getOrderById(id: id) }"],
    ["no read at all", "InstanceView { }"],
  ])("refuses %s", async (_what, body) => {
    expect(await codes(system(body))).toContain("loom.ui-instance-view-of");
  });

  it("leaves an operation the api does not route to that refusal", async () => {
    const got = await codes(system("InstanceView { of: SalesApi.getShipment(id: id) }"));
    expect(got).toContain("loom.api-call-unknown-operation");
    expect(got).not.toContain("loom.ui-instance-view-of");
  });

  it("is refused on a frozen design pack", async () => {
    const r = await validate(system(VIEW, "mantine"));
    expect(
      r.diagnostics.some(
        (d) => d.code === "loom.target-frozen-unsupported" && d.message.includes("`InstanceView`"),
      ),
    ).toBe(true);
  });
});
