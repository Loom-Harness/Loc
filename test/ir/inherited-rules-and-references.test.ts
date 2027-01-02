// What a subtype takes from its abstract base, and an id of an aggregate that
// another deployable hosts: the models the checks accept, and the words of the
// refusals that stay.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { isChangeAudited } from "../../src/ir/plan/change-audit.js";
import { snapshottedAggregates } from "../../src/ir/plan/snapshot.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function check(src: string) {
  const { model, errors, warnings } = await parseString(src);
  expect(errors).toEqual([]);
  const loom = enrichLoomModel(lowerModel(model));
  return { loom, warnings, diags: validateLoomModel(loom) };
}

const system = (context: string): string => `
system S {
  subdomain D { context C has handlers { ${context} } }
  api A has routes(of: D)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  resources: [st]  serves: A  port: 3000 }
}
language L { term Bike { plural: Bikes } }
`;

describe("`is changeAudited` on an abstract base", () => {
  it.each([
    ["on the base alone", "is changeAudited", ""],
    ["on the base and the subtype", "is changeAudited", "is changeAudited"],
    ["on the subtype alone", "", "is changeAudited"],
  ])("%s, the subtype keeps a trail and has the read of it", async (_where, base, sub) => {
    const { loom, diags } = await check(
      system(`abstract aggregate Art ${base} { title: string }
        aggregate Bike extends Art ${sub} has crud { }
        policy { read AuditEntry requires true }`),
    );
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
    const ctx = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    expect(isChangeAudited(ctx.aggregates.find((a) => a.name === "Bike")!)).toBe(true);
    expect(ctx.repositories.find((r) => r.aggregateName === "Bike")!.historyFind).toBeDefined();
    // The observers record the subtype's row, so its class carries the snapshot.
    expect(snapshottedAggregates(ctx).has("Bike")).toBe(true);
    expect(ctx.queryHandlers!.map((h) => h.name)).toContain("GetBikeHistory");
  });
});

describe("change observers written by hand on an abstract base", () => {
  const observers = (host: string) =>
    [
      ["onCreate", "after: snapshot(this)"],
      ["onUpdate", "before: snapshot(persisted), after: snapshot(this)"],
      ["onDelete", "before: snapshot(this)"],
    ]
      .map(
        ([event, rows]) => `observe ${event} { AuditEntry.create(kind: change, targetType: ${host},
          targetId: this.id, action: command.name, commandId: command.id, ${rows}, at: now()) }`,
      )
      .join("\n");

  it.each([
    ["`typeName(this)`", "typeName(this)", ["GetBikeHistory"]],
    ["the subtype's name as text", '"Bike"', ["GetBikeHistory"]],
    // Its entries are the base's, so the subtype has no trail to read.
    ["the base's name as text", '"Art"', []],
  ])("that name %s", async (_what, host, reads) => {
    const { loom, diags } = await check(
      system(`abstract aggregate Art { title: string  ${observers(host)} }
        aggregate Bike extends Art has crud { }
        policy { read AuditEntry requires true }`),
    );
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
    const handlers = loom.systems[0]!.subdomains[0]!.contexts[0]!.queryHandlers ?? [];
    expect(handlers.map((h) => h.name).filter((n) => n.endsWith("History"))).toEqual(reads);
  });
});

describe("`provenanced` on a field of an abstract base", () => {
  const model = (operation: string) =>
    system(`abstract aggregate Article { price: money provenanced }
      aggregate Bike extends Article { gears: int  ${operation} }`);

  it("counts a subtype's write, and says the pair is not supported", async () => {
    const { warnings, diags } = await check(model("operation reprice(p: money) { price := p }"));
    expect(warnings.filter((w) => w.includes("never written"))).toEqual([]);
    const [base] = diags.filter((d) => d.code === "loom.target-unsupported");
    expect(base!.message).toBe(
      "aggregate 'Article': a `provenanced` field together with being extended (one shared table) " +
        "is not supported on deployable 'api' (backend 'node'). Use one without the other.",
    );
  });

  it("still warns where no aggregate of the line writes it", async () => {
    const { warnings } = await check(model("operation shift(g: int) { gears := g }"));
    expect(warnings.filter((w) => w.includes("never written"))).toHaveLength(1);
  });
});

describe("an id of an aggregate another deployable hosts", () => {
  const model = (order: string, body: string) => `
system S {
  subdomain D1 { context Sales has handlers { aggregate Order has crud { ref: string  derived display: string = ref } } }
  subdomain D2 { context Service has handlers { aggregate Job has crud { title: string  ${order}: Sales.Order id? unchecked } } }
  api SalesApi has routes(of: D1)
  api ServiceApi has routes(of: D2)
  storage db { type: postgres }
  resource a { for: Sales, kind: state, use: db }
  resource b { for: Service, kind: state, use: db }
  deployable shop { platform: node  contexts: [Sales]  resources: [a]  serves: SalesApi  port: 3000 }
  deployable workshop { platform: node  contexts: [Service]  resources: [b]  serves: ServiceApi  port: 3001 }
  ui Bench ${body}
  deployable bench { platform: web  design: shadcn  targets: workshop  ui: Bench { ServiceApi: workshop }  port: 3002 }
}
language L { term Job { plural: Jobs } term Order { plural: Orders } }
`;
  const errorsOf = async (order: string, body: string) =>
    (await check(model(order, body))).diags.filter((d) => d.severity === "error");
  const page = (body: string) => `{ page Jobs { route: "/"  body: ${body} } }`;
  const TITLES =
    "QueryView { of: ServiceApi.listJobs(), data: rows => Stack { For { rows, r => Text { r.title } } } }";

  it("is accepted where no page shows it or asks for it", async () => {
    expect(await errorsOf("order", page(TITLES))).toEqual([]);
    expect(await errorsOf("internal order", "has pages(of: [ServiceApi]) { }")).toEqual([]);
  });

  it.each([
    ["generated pages", "has pages(of: [ServiceApi]) { }"],
    ["a create form", page("CreateForm { ServiceApi.createJob }")],
  ])("is refused in %s, which need the row", async (_where, body) => {
    const errors = await errorsOf("order", body);
    expect(errors.map((d) => d.code)).toEqual(["loom.ui-aggregate-unserved"]);
    expect(errors[0]!.message).toContain("leave that field out of the page");
  });
});
