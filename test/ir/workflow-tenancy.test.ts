// Which workflows' instance rows carry an org (`workflow-tenancy.ts`): every
// reader of the rows applies the tenant floor exactly when this says so.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { parseString } from "../_helpers/parse.js";

const sys = (context: "multitenancy" | "shared", tenancy = true) => `system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    ${tenancy ? "tenancy using Org" : ""}
    context D { aggregate Org has crud { name: string } }
    context C ${context === "multitenancy" ? "has multitenancy " : ""}{
      aggregate P has crud { name: string  operation go() { emit Went { p: this.id } } }
      event Went { p: P id }
      workflow W {
        p: P id
        create(w: Went) by w.p { }
      }
    }
  }
  storage db { type: postgres }
  resource dst { for: D, kind: state, use: db }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node contexts: [D, C] dataSources: [dst, st] port: 8080 auth: required ${tenancy ? "tenant: user.tenantId" : ""} serves: none }
}`;

async function tenanted(src: string): Promise<boolean> {
  const { model } = await parseString(src, { validate: false });
  const contexts = enrichLoomModel(lowerModel(model)).systems[0]!.subdomains[0]!.contexts;
  return contexts.find((c) => c.name === "C")!.workflows[0]!.instanceTenancy === true;
}

describe("workflow instance tenancy", () => {
  it("a tenant event starts an instance that carries its org", async () => {
    expect(await tenanted(sys("multitenancy"))).toBe(true);
  });
  it("a workflow only org-less events start keeps shared rows", async () => {
    expect(await tenanted(sys("shared"))).toBe(false);
  });
  it("no tenancy, no org", async () => {
    expect(await tenanted(sys("shared", false))).toBe(false);
  });
});
