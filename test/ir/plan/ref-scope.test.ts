// The reference-scope decision (`src/ir/plan/ref-scope.ts`): which persisted
// `X id` a save must probe.  Pure IR facts, so pinned here; the probe's
// behaviour is the isolation e2e's `assertReferenceAdmission`.

import { describe, expect, it } from "vitest";
import {
  admittedReferences,
  foreignReferences,
  scopedReferences,
} from "../../../src/ir/plan/ref-scope.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

const SRC = `
system R {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Invoice is tenantOwned, optimisticallyConcurrent has crud { number: string }
      aggregate Plan is optimisticallyConcurrent, has crud { code: string }
      aggregate Payment is tenantOwned, optimisticallyConcurrent has crud {
        invoice: Invoice id
        backup: Invoice id?
        others: Invoice id[]
        plan: Plan id?
        payer: Org id?
        contains lines: Line[]
        entity Line { invoice: Invoice id }
      }
      policy { write Org requires currentUser.isSystem }
    }
    context Other has handlers {
      aggregate Claim is tenantOwned, optimisticallyConcurrent has crud { invoice: Main.Invoice id }
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource ot { for: Other, kind: state, use: pg }
  deployable d { platform: node, contexts: [Main, Other], dataSources: [st, ot], serves: MainApi, port: 3000, auth: required tenant: user.tenantId }
}
`;

describe("ref-scope plan", () => {
  it("probes tenantOwned targets only, through parts, optionals and collections", async () => {
    const ctx = enrichedContexts(await buildLoomModel(SRC)).find((c) => c.name === "Main")!;
    const payment = ctx.aggregates.find((a) => a.name === "Payment")!;
    const scopes = scopedReferences(payment, ctx.aggregates).map((r) => [
      r.part ?? "",
      r.field,
      r.scope,
      r.collection,
      r.optional,
    ]);
    expect(scopes).toEqual([
      ["", "invoice", "row-tenant", false, false],
      ["", "backup", "row-tenant", false, true],
      ["", "others", "row-tenant", true, false],
      // crossTenant data and the registry are global: the FK decides.
      ["", "plan", "global", false, true],
      ["", "payer", "global", false, true],
      ["Line", "invoice", "row-tenant", false, false],
    ]);
    expect(admittedReferences(payment, ctx.aggregates).map((r) => r.field)).toEqual([
      "invoice",
      "backup",
      "others",
      "invoice",
    ]);
    expect(admittedReferences(payment, ctx.aggregates)[3]!.via).toEqual([
      { contain: "lines", collection: true, optional: false },
    ]);
  });

  it("a tenantOwned target with no table beside the row is unresolvable", async () => {
    const loom = await buildLoomModel(SRC);
    const ctxs = enrichedContexts(loom);
    const other = ctxs.find((c) => c.name === "Other")!;
    const all = ctxs.flatMap((c) => c.aggregates);
    const claim = other.aggregates.find((a) => a.name === "Claim")!;
    expect(
      scopedReferences(claim, other.aggregates, ({ name }) => all.find((a) => a.name === name)).map(
        (r) => r.scope,
      ),
    ).toEqual(["unresolvable"]);
    expect(admittedReferences(claim, other.aggregates)).toEqual([]);
  });

  it("checks a foreign reference the deployable reaches on the writer's storage", async () => {
    const loom = await buildLoomModel(SRC);
    const sys = loom.systems[0]!;
    const ctxs = enrichedContexts(loom);
    const other = ctxs.find((c) => c.name === "Other")!;
    const claim = other.aggregates.find((a) => a.name === "Claim")!;
    const dep = sys.deployables.find((d) => d.name === "d")!;
    const reached = foreignReferences(claim, other, ctxs, { sys, dep });
    expect(reached.map((r) => [r.field, r.target, r.context, r.reach])).toEqual([
      ["invoice", "Invoice", "Main", "checked"],
    ]);
    // Another storage: the producer's read port answers.
    const split = {
      ...sys,
      dataSources: sys.dataSources.map((d) =>
        d.contextName === "Main" ? { ...d, storageName: "elsewhere" } : d,
      ),
    };
    expect(foreignReferences(claim, other, ctxs, { sys: split, dep }).map((r) => r.reach)).toEqual([
      "port",
    ]);
    // A deployable not hosting the producer: nothing to probe.
    const alone = { ...dep, contextNames: ["Other"] };
    expect(foreignReferences(claim, other, ctxs, { sys, dep: alone }).map((r) => r.reach)).toEqual([
      "unreachable",
    ]);
  });
});
