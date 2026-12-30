// Which events a hand-written body may raise: what the same body written in the model
// could (`loom.cross-tenant-event-raised`).  The booted half, with the types, is
// `test/fixtures/corpus/extern-caller.ddd`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { raisableEvents } from "../../../src/ir/plan/raisable-events.js";
import { tenancyViews } from "../../../src/ir/util/tenancy-view.js";
import { parseString } from "../../_helpers/parse.js";

const post = (owned: string) => `context Post has handlers {
  event Told${owned} { at: datetime }
  event Loud { at: datetime }
  aggregate Memo is optimisticallyConcurrent${owned.replace(" is", ",")} { text: string }
  aggregate Notice is optimisticallyConcurrent { text: string }
}`;
const registry = (name: string) =>
  `context ${name}s has handlers { aggregate ${name} is optimisticallyConcurrent { name: string } }`;

/** What a handler, an operation of `Memo` and one of `Notice` may raise, under each
 *  view of the system. */
async function raisable(subdomains: string, fields: string) {
  const { model, errors } = await parseString(`system S {
    user { id: string  ${fields} }
    ${subdomains}
  }`);
  expect(errors).toEqual([]);
  return tenancyViews(enrichLoomModel(lowerModel(model)).systems[0]!).map((view) => {
    const ctx = view.subdomains.flatMap((s) => s.contexts).find((c) => c.name === "Post")!;
    const of = (name: string) => ctx.aggregates.find((a) => a.name === name);
    return [undefined, of("Memo"), of("Notice")].map((a) => raisableEvents(ctx, view, a));
  });
}

describe("the events a hand-written body may raise", () => {
  const all = ["Told", "Loud"];

  it("leaves the shared ones to a shared aggregate", async () => {
    const one = `subdomain D { tenancy using Org  ${registry("Org")}  ${post(" is tenantOwned")} }`;
    expect(await raisable(one, "tenantId: Org id")).toEqual([[["Told"], ["Told"], all]]);
  });

  it("is each of them without a tenancy", async () => {
    expect(await raisable(`subdomain D { ${post("")} }`, "")).toEqual([[all, all, all]]);
  });

  it("is none for a handler of a context outside every tenancy, whoever hosts it", async () => {
    const several = `subdomain A { tenancy using Org  ${registry("Org")} }
      subdomain B { tenancy using Lab  ${registry("Lab")} }
      subdomain C { ${post("")} }`;
    const each = await raisable(several, "orgId: Org id?  labId: Lab id?");
    expect(each).toHaveLength(3);
    for (const view of each) expect(view).toEqual([[], all, all]);
  });
});
