// The reference-scope decision (`src/ir/plan/ref-scope.ts`): which persisted
// `X id` a save must probe.  Pure IR facts, so pinned here; the probe's
// behaviour is the isolation e2e's `assertReferenceAdmission`.

import { describe, expect, it } from "vitest";
import { crossContextForeignKeys } from "../../../src/ir/plan/cross-context-fk.js";
import {
  admittedFieldReferences,
  admittedReferences,
  foreignReferences,
  referencedRows,
  referencePath,
  refScopeOf,
  scopedReferences,
  unkeyedReferences,
} from "../../../src/ir/plan/ref-scope.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

const SRC = `
system R {
  user { id: string  tenantId: Org id }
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
  deployable d { platform: node, contexts: [Main, Other], resources: [st, ot], serves: MainApi, port: 3000, auth: required tenant: user.tenantId }
}
`;

describe("ref-scope plan", () => {
  it("probes tenantOwned targets only, through parts, optionals and collections", async () => {
    const ctx = enrichedContexts(await buildLoomModel(SRC)).find((c) => c.name === "Main")!;
    const payment = ctx.aggregates.find((a) => a.name === "Payment")!;
    const scopes = scopedReferences(payment, ctx).map((r) => [
      r.part ?? "",
      referencePath(r),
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
    expect(admittedReferences(payment, ctx).map(referencePath)).toEqual([
      "invoice",
      "backup",
      "others",
      "invoice",
    ]);
    expect(admittedReferences(payment, ctx)[3]!.via).toEqual([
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
      scopedReferences(claim, other, ({ name }) => ({
        agg: all.find((a) => a.name === name)!,
        home: ctxs[0]!,
      })).map((r) => r.scope),
    ).toEqual(["unresolvable"]);
    expect(admittedReferences(claim, other)).toEqual([]);
  });

  it("checks a foreign reference the deployable reaches on the writer's storage", async () => {
    const loom = await buildLoomModel(SRC);
    const sys = loom.systems[0]!;
    const ctxs = enrichedContexts(loom);
    const other = ctxs.find((c) => c.name === "Other")!;
    const claim = other.aggregates.find((a) => a.name === "Claim")!;
    const dep = sys.deployables.find((d) => d.name === "d")!;
    const reached = foreignReferences(claim, other, ctxs, { sys, dep });
    expect(reached.map((r) => [referencePath(r), r.target, r.context, r.reach])).toEqual([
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

describe("a reference to a base type", () => {
  const based = (owned: string, platform = "node") => `
system R {
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org is optimisticallyConcurrent { name: string }
      abstract aggregate Party { name: string }
      aggregate Person extends Party${owned} { nick: string }
      abstract aggregate Company extends Party { size: int }
      aggregate Firm extends Company${owned} { vat: string }
      aggregate Deal is tenantOwned { party: Party id  firm: Company id  one: Person id }
      policy { read Firm requires currentUser.isSystem }
    }
    context Other has handlers {
      aggregate Claim is tenantOwned { party: Main.Party id  person: Main.Person id }
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource ot { for: Other, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [Main, Other], resources: [st, ot], serves: MainApi, port: 3000, auth: required tenant: user.tenantId }
}`;
  const OWNED = " is tenantOwned";
  const load = async (source: string) => {
    const loom = await buildLoomModel(source);
    const contexts = enrichedContexts(loom);
    const agg = (name: string) =>
      contexts.flatMap((c) => c.aggregates).find((a) => a.name === name)!;
    const main = contexts.find((c) => c.name === "Main")!;
    return { loom, contexts, main, agg };
  };

  it("resolves as one to its subtypes does", async () => {
    const scopes = async (owned: string) => {
      const { main, agg } = await load(based(owned));
      return scopedReferences(agg("Deal"), main).map((r) => r.scope);
    };
    expect(await scopes(OWNED)).toEqual(["row-tenant", "row-tenant", "row-tenant"]);
    expect(await scopes("")).toEqual(["global", "global", "global"]);
  });

  it("is never global where the base has no row to name", () => {
    expect(refScopeOf([], true)).toBe("unresolvable");
  });

  it("names a row below the base, a base in the middle included", async () => {
    const { main, agg } = await load(based(""));
    const rows = (name: string) => referencedRows(agg(name), main.aggregates).map((a) => a.name);
    expect(rows("Party")).toEqual(["Person", "Firm"]);
    expect(rows("Company")).toEqual(["Firm"]);
    // The foreign key alone tells a row of the root from none, and nothing below it.
    expect(unkeyedReferences(agg("Deal"), main).map(referencePath)).toEqual(["firm", "one"]);
  });

  it("asks each subtype's read gate from another context", async () => {
    const { loom, contexts, agg } = await load(based(OWNED));
    const sys = loom.systems[0]!;
    const other = contexts.find((c) => c.name === "Other")!;
    const gated = foreignReferences(agg("Claim"), other, contexts, {
      sys,
      dep: sys.deployables[0]!,
    }).map((r) => [referencePath(r), r.gate !== undefined]);
    expect(gated).toEqual([
      ["party", true],
      ["person", false],
    ]);
  });

  it("is refused on a frozen backend where a subtype adds the scope", async () => {
    const refused = async (owned: string) =>
      validateLoomModel((await load(based(owned, "python"))).loom)
        .filter(
          (d) => d.code === "loom.target-frozen-unsupported" && d.message.includes("base type"),
        )
        .map((d) => d.source);
    expect(await refused(OWNED)).toHaveLength(2);
    expect(await refused("")).toEqual([]);
  });

  describe("a reference inside a value object", () => {
    const held = (deal: string, rest = "") => `
system V {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org { name: string }
      aggregate Party is tenantOwned { name: string }
      aggregate Good { name: string }
      published valueObject Ref { party: Party id  spare: Party id?  given: Party id unchecked }
      valueObject Pair { one: Ref  two: Ref? }
      valueObject Use { good: Good id }
      aggregate Deal is tenantOwned { ${deal} }
    }
    context Other has handlers {
      valueObject Visit { who: Main.Party id }
      aggregate Claim is tenantOwned { ref: Main.Ref  visit: Visit  visits: Visit[] }
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource ot { for: Other, kind: state, use: pg }
  deployable d { platform: node, contexts: [Main, Other], resources: [st, ot], serves: MainApi, port: 3000, auth: required tenant: user.tenantId }
}${rest}`;

    it("is one of the row, at any depth, in its own scope", async () => {
      const { main, agg } = await load(
        held(
          "ref: Ref  pair: Pair?  refs: Ref[]  contains lines: Line[]  entity Line { ref: Ref }",
        ),
      );
      const refs = scopedReferences(agg("Deal"), main).filter((r) => !r.unchecked);
      expect(
        refs.map((r) => [r.part ?? "", referencePath(r), r.scope, r.collection, r.optional]),
      ).toEqual([
        ["", "ref.party", "row-tenant", false, false],
        ["", "ref.spare", "row-tenant", false, true],
        ["", "pair.one.party", "row-tenant", false, true],
        ["", "pair.one.spare", "row-tenant", false, true],
        ["", "pair.two.party", "row-tenant", false, true],
        ["", "pair.two.spare", "row-tenant", false, true],
        ["", "refs.party", "row-tenant", true, false],
        ["", "refs.spare", "row-tenant", true, true],
        ["Line", "ref.party", "row-tenant", false, false],
        ["Line", "ref.spare", "row-tenant", false, true],
      ]);
      // `unchecked` on the value object's field opts it out wherever it is stored.
      expect(
        admittedReferences(agg("Deal"), main).filter((r) => referencePath(r).endsWith("given")),
      ).toEqual([]);
      // A frozen backend's list leaves them out, and the model is refused there.
      expect(admittedFieldReferences(agg("Deal"), main.aggregates)).toEqual([]);
    });

    it("to a shared row is asked for where no foreign key decides: in a list", async () => {
      const { main, agg } = await load(held("use: Use  uses: Use[]"));
      expect(unkeyedReferences(agg("Deal"), main).map(referencePath)).toEqual(["uses.good"]);
    });

    it("names its own context's aggregate where a value object of another context holds it", async () => {
      const { loom, contexts, agg } = await load(held("ref: Ref"));
      const sys = loom.systems[0]!;
      const other = contexts.find((c) => c.name === "Other")!;
      const deployment = { sys, dep: sys.deployables[0]! };
      const checked = foreignReferences(agg("Claim"), other, contexts, deployment);
      expect(checked.map((r) => [referencePath(r), r.context, r.reach])).toEqual([
        ["ref.party", "Main", "checked"],
        ["ref.spare", "Main", "checked"],
        ["ref.given", "Main", "unchecked"],
        ["visit.who", "Main", "checked"],
        ["visits.who", "Main", "checked"],
      ]);
      // The child table of a list keys only the row that holds it.
      const keyed = crossContextForeignKeys(agg("Claim"), other, contexts, {
        ...deployment,
        frozen: false,
      });
      expect(keyed.map(referencePath)).toEqual(["ref.party", "ref.spare", "visit.who"]);
    });

    it("is refused where the save has no probe for it", async () => {
      const codes = async (source: string) =>
        validateLoomModel(await buildLoomModel(source))
          .filter((d) => /ref\.party/.test(d.message))
          .map((d) => d.code);
      const model = held("ref: Ref");
      expect(await codes(model)).toEqual([]);
      expect(
        await codes(
          model.replace("kind: state, use: pg", "kind: state, use: pg, shape: { Deal: document }"),
        ),
      ).toEqual(["loom.target-unsupported"]);
      expect(await codes(model.replace("platform: node", "platform: java"))).toContain(
        "loom.target-frozen-unsupported",
      );
    });
  });
});
