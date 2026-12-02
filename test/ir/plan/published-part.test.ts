// `isPublishedDecl`: a context's event, enum, value object or record is in
// its published part exactly when it is marked `published`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { isPublishedDecl } from "../../../src/ir/plan/published-part.js";
import { parseValid } from "../../_helpers/parse.js";

const SRC = `
valueobject Money { amount: decimal  currency: string }
system S {
  context Orders {
    published enum Priority { Low, High }
    enum Stage { Draft, Done }
    published valueobject Line { qty: int  priority: Priority }
    valueobject Note { text: string }
    published command PlaceOrder { total: Money }
    query OrdersByStage { stage: Stage }
    published event OrderPlaced { order: Order id  priority: Priority  line: Line }
    event OrderDrafted { order: Order id  stage: Stage }
    aggregate Order with crudish { priority: Priority  stage: Stage  note: Note? }
    repository Orders for Order
  }
}
`;

async function orders() {
  const model = enrichLoomModel(lowerModel(await parseValid(SRC)));
  return model.systems[0].subdomains.flatMap((s) => s.contexts).find((c) => c.name === "Orders")!;
}

describe("isPublishedDecl", () => {
  it("admits the declarations marked `published`, of each kind", async () => {
    const c = await orders();
    expect(isPublishedDecl(c.events.find((e) => e.name === "OrderPlaced")!)).toBe(true);
    expect(isPublishedDecl(c.enums.find((e) => e.name === "Priority")!)).toBe(true);
    expect(isPublishedDecl(c.valueObjects.find((v) => v.name === "Line")!)).toBe(true);
    expect(isPublishedDecl(c.payloads.find((p) => p.name === "PlaceOrder")!)).toBe(true);
  });

  it("leaves out the declarations without the word", async () => {
    const c = await orders();
    expect(isPublishedDecl(c.events.find((e) => e.name === "OrderDrafted")!)).toBe(false);
    expect(isPublishedDecl(c.enums.find((e) => e.name === "Stage")!)).toBe(false);
    expect(isPublishedDecl(c.valueObjects.find((v) => v.name === "Note")!)).toBe(false);
    expect(isPublishedDecl(c.payloads.find((p) => p.name === "OrdersByStage")!)).toBe(false);
  });

  it("leaves out a root-level declaration folded into the context", async () => {
    const c = await orders();
    const money = c.valueObjects.find((v) => v.name === "Money")!;
    expect(money.systemLevel).toBe(true);
    expect(isPublishedDecl(money)).toBe(false);
  });
});
