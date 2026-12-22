// The row scope of a workflow's instance rows (`workflowInstanceRowScope`):
// under a tenancy every workflow has one, whatever starts it.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { workflowInstanceRowScope } from "../../src/ir/plan/route-scope.js";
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

async function scope(src: string) {
  const { model } = await parseString(src, { validate: false });
  const contexts = enrichLoomModel(lowerModel(model)).systems[0]!.subdomains[0]!.contexts;
  return workflowInstanceRowScope(contexts.find((c) => c.name === "C")!.workflows[0]!);
}

describe("workflow instance row scope", () => {
  it("is the org column for a workflow a tenant event starts", async () => {
    expect(await scope(sys("multitenancy"))).toEqual({ field: "tenantId", column: "tenant_id" });
  });
  it("is the same for one a shared event starts: its rows store no org", async () => {
    expect((await scope(sys("shared")))?.column).toBe("tenant_id");
  });
  it("is absent without a tenancy", async () => {
    expect(await scope(sys("shared", false))).toBeUndefined();
  });
});
