// Gate for D-SHARING (docs/decisions).
// Phase ⑥ composition of `policy` level rules and row rules (D-SHARING): the
// IR shape the five backends render.  What the composed scope DOES at runtime
// is the `policy-row-rules` corpus fixture's job; this pins the composition's
// structure — which slot it takes, what stays byte-neutral, and the arms a
// `when` leaves — none of which a booted tier can name.

import { describe, expect, it } from "vitest";
import type { AggregateIR, ExprIR } from "../../src/ir/types/loom-ir.js";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import { walkExprDeep } from "../../src/ir/util/walk.js";
import { buildLoomModel } from "../_helpers/ir.js";

const system = (policy: string, extra = "") => `
system S {
  roles { clerk }
  user { id: string  tenantId: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned, timestamped, attributed has crud { title: string  owner: string }
      aggregate Tag is tenantOwned has crud { doc: Doc id  grantee: string }
      ${extra}
      policy { ${policy} }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 3000 auth: required tenant: user.tenantId serves: none }
}`;

async function doc(policy: string): Promise<AggregateIR> {
  const m = await buildLoomModel(system(policy));
  return m.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === "Doc")!;
}

function kinds(e: ExprIR | undefined): string[] {
  const out: string[] = [];
  walkExprDeep(e, (x) => out.push(x.kind === "binary" ? x.op : x.kind));
  return out;
}

describe("policy scope composition", () => {
  it("leaves an aggregate with only `allow local` byte-neutral", async () => {
    const plain = await doc("");
    const local = await doc("allow local on Doc  allow write local on Doc");
    expect(loweredAggregate(local).contextFilters).toEqual(loweredAggregate(plain).contextFilters);
    expect(loweredAggregate(local).writeScopeFilter).toBeUndefined();
  });

  it("ORs a row rule into the tenantOwned slot and gives the aggregate a write scope", async () => {
    const plain = await doc("");
    const ruled = await doc(
      "allow on Doc as d where exists Tag as t where t.doc == d.id and t.tenantId == d.tenantId and t.grantee == currentUser.tenantId",
    );
    const slot = loweredAggregate(ruled).contextFilterOrigins.indexOf("tenantOwned");
    expect(slot).toBe(loweredAggregate(plain).contextFilterOrigins.indexOf("tenantOwned"));
    expect(loweredAggregate(ruled).contextFilters).toHaveLength(
      loweredAggregate(plain).contextFilters.length,
    );
    const composed = loweredAggregate(ruled).contextFilters[slot]!;
    expect(composed.kind === "binary" && composed.op).toBe("||");
    expect(kinds(composed)).toContain("exists");
    // A read rule never widens writes: the write scope is the floor alone.
    expect(loweredAggregate(ruled).writeScopeFilter).toEqual(
      loweredAggregate(plain).contextFilters[slot],
    );
  });

  it("gives a caller no `when` admits no reach: there is no fallback arm", async () => {
    const d = await doc(`allow own on Doc when currentUser.role == clerk`);
    const composed =
      loweredAggregate(d).contextFilters[
        loweredAggregate(d).contextFilterOrigins.indexOf("tenantOwned")
      ]!;
    const ops = kinds(composed);
    expect(ops).toContain("==");
    expect(ops).not.toContain("!=");
    expect(ops).not.toContain("||");
  });

  it("reads a bool claim that stands by itself as the comparison it means", async () => {
    const written = await doc(
      "allow own on Doc when not currentUser.isSystem and currentUser.isSystem",
    );
    const spelled = await doc(
      "allow own on Doc when not (currentUser.isSystem == true) and (currentUser.isSystem == true)",
    );
    expect(kinds(loweredAggregate(written).contextFilters[0])).toEqual(
      kinds(loweredAggregate(spelled).contextFilters[0]),
    );
  });

  it("composes the registry rung onto the registry's self-scope", async () => {
    const m = await buildLoomModel(system(`allow on Org when currentUser.role == clerk`));
    const org = m.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === "Org")!;
    const slot = loweredAggregate(org).contextFilterOrigins.indexOf("tenancy");
    expect(slot).toBeGreaterThanOrEqual(0);
    const composed = loweredAggregate(org).contextFilters[slot]!;
    expect(composed.kind === "binary" && composed.op).toBe("||");
  });

  it("an unconditional `own` replaces `local` for every caller", async () => {
    const d = await doc("allow own on Doc");
    const ops = kinds(
      loweredAggregate(d).contextFilters[
        loweredAggregate(d).contextFilterOrigins.indexOf("tenantOwned")
      ],
    );
    expect(ops).not.toContain("||");
    expect(ops.filter((o) => o === "==")).toHaveLength(2);
  });
});
