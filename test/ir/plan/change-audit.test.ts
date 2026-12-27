// `isChangeAudited` reads the observers by shape: `is changeAudited` and the
// same three observers written by hand are one fact, a missing join point or
// another target type is not, and a change-audited aggregate serves history.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { isChangeAudited } from "../../../src/ir/plan/change-audit.js";
import type { EnrichedAggregateIR } from "../../../src/ir/types/loom-ir.js";
import { aggServesHistory, maskedHistoryFields } from "../../../src/ir/util/audit-history.js";
import { parseValid } from "../../_helpers/index.js";

const observer = (event: string, target: string) => `
        observe ${event} when command.isPublic {
          AuditEntry.create(kind: change, targetType: ${target}, targetId: this.id,
            action: command.name, commandId: command.id, actor: currentUser.copy, at: now())
        }`;

const source = (header: string, observers: string) => `
system S {
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Shop {
    context Orders has handlers {
      aggregate Order ${header} {
        title: string${observers}
      }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Orders]
    dataSources: [ordersState]
    port: 4000
    auth: required
  serves: none
  }
}`;

async function order(
  header: string,
  observers = "",
): Promise<{
  agg: EnrichedAggregateIR;
  payloads: Parameters<typeof aggServesHistory>[0];
}> {
  const model = enrichLoomModel(lowerModel(await parseValid(source(header, observers))));
  const ctx = model.systems[0]!.subdomains[0]!.contexts[0]!;
  return { agg: ctx.aggregates.find((a) => a.name === "Order")!, payloads: ctx.payloads };
}

describe("isChangeAudited", () => {
  it("holds for `is changeAudited` and serves its history from the store", async () => {
    const { agg, payloads } = await order("has crud, is changeAudited");
    expect(isChangeAudited(agg)).toBe(true);
    expect(aggServesHistory(payloads, agg)).toBe(true);
    expect(maskedHistoryFields(payloads, agg)).toEqual([]);
  });

  it("holds for the same three observers written by hand", async () => {
    const hand = ["onCreate", "onUpdate", "onDelete"].map((e) => observer(e, '"Order"')).join("");
    const { agg } = await order("has crud", hand);
    expect(isChangeAudited(agg)).toBe(true);
  });

  it("does not hold when a join point is unobserved", async () => {
    const two = ["onCreate", "onUpdate"].map((e) => observer(e, '"Order"')).join("");
    const { agg, payloads } = await order("has crud", two);
    expect(isChangeAudited(agg)).toBe(false);
    expect(aggServesHistory(payloads, agg)).toBe(false);
  });

  it("does not hold when the entries name another target type", async () => {
    const other = ["onCreate", "onUpdate", "onDelete"].map((e) => observer(e, '"Other"')).join("");
    const { agg } = await order("has crud", other);
    expect(isChangeAudited(agg)).toBe(false);
  });
});
