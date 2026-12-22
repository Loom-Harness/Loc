// The row scope of a workflow's instance rows (`workflowInstanceRowScope`):
// under a tenancy every workflow on a live backend has one, whatever starts it,
// and its tenant-less rows are readable only through a header gate that reads
// token permissions alone.  What a booted backend does with it is the corpus
// fixture `workflow-instance-tenancy`; here are the gate shapes that fixture
// cannot write (a role or org gate is refused on a workflow a shared event
// starts), the migration of rows stored before the column, and the stream id,
// whose tenant prefix only two concurrent first appends would tell apart.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { workflowInstanceRowScope } from "../../src/ir/plan/route-scope.js";
import type { TableShape } from "../../src/ir/types/migrations-ir.js";
import { diffSchema } from "../../src/system/migrations-builder.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

interface Shape {
  gate?: string;
  tenancy?: boolean;
  platform?: string;
  grants?: string;
}

const sys = ({ gate, tenancy = true, platform = "node", grants }: Shape) => `system S {
  roles { admin${grants ? ` grants [${grants}]` : ""} }
  user { id: string  tenantId: string  role: string  permissions: string[] }
  subdomain M {
    permissions { ops  wide implies ops }
    ${tenancy ? "tenancy using Org" : ""}
    context D { aggregate Org has crud { name: string } }
    context C {
      aggregate P has crud { name: string  operation go() { emit Went { p: this.id } } }
      event Went { p: P id }
      workflow W ${gate ? `requires ${gate} ` : ""}{
        p: P id
        create(w: Went) by w.p { }
      }
    }
  }
  storage db { type: postgres }
  resource dst { for: D, kind: state, use: db }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: ${platform} contexts: [D, C] dataSources: [dst, st] port: 8080 auth: required ${tenancy ? "tenant: user.tenantId" : ""} serves: none }
}`;

async function scope(shape: Shape) {
  const { model } = await parseString(sys(shape), { validate: false });
  const contexts = enrichLoomModel(lowerModel(model)).systems[0]!.subdomains[0]!.contexts;
  return workflowInstanceRowScope(contexts.find((c) => c.name === "C")!.workflows[0]!);
}

const OPS = "currentUser.permissions.contains(permissions.ops)";

describe("workflow instance row scope", () => {
  it("is the org column", async () => {
    expect(await scope({})).toEqual({
      field: "tenantId",
      column: "tenant_id",
      tenantlessReadable: false,
    });
  });
  it("is absent without a tenancy, and on a context a frozen backend hosts", async () => {
    expect(await scope({ tenancy: false })).toBeUndefined();
    expect(await scope({ platform: "java" })).toBeUndefined();
  });
  it.each([
    ["a permission", OPS, true],
    ["two permissions", `${OPS} || ${OPS}`, true],
    ["no gate", undefined, false],
    ["a role", "currentUser.role == admin", false],
    ["a permission or a role", `${OPS} || currentUser.role == admin`, false],
    ["the caller's org claim", `currentUser.tenantId == "acme"`, false],
    ["the current tenant", `organizationContext.org == "acme"`, false],
    ["the absence of a permission", `!${OPS}`, false],
    ["a constant", "true", false],
  ])("admits tenant-less rows through %s: %s", async (_name, gate, readable) => {
    expect((await scope({ gate }))?.tenantlessReadable).toBe(readable);
  });
  it("treats a permission a role grants, or one implying it is granted, as the role's", async () => {
    expect((await scope({ gate: OPS, grants: "ops" }))?.tenantlessReadable).toBe(false);
    expect((await scope({ gate: OPS, grants: "wide" }))?.tenantlessReadable).toBe(false);
  });
});

describe("the instance table's key", () => {
  const table = (columns: string[], primaryKey: string[], rekeyable?: boolean): TableShape => ({
    name: "ws",
    ownerModule: "M",
    columns: columns.map((name) => ({ name, type: { kind: "text" }, nullable: false })),
    primaryKey,
    foreignKeys: [],
    indexes: [],
    ...(rekeyable ? { rekeyable } : {}),
  });

  it("is replaced on an existing table once the org column is added", () => {
    const steps = diffSchema(
      { tables: [table(["p"], ["p"])] },
      { tables: [table(["p", "tenant_id"], ["tenant_id", "p"], true)] },
    );
    expect(steps.map((s) => (s.op === "sqlExec" ? s.sql : s.op))).toEqual([
      "addColumn",
      'ALTER TABLE "ws" DROP CONSTRAINT "ws_pkey";',
      'ALTER TABLE "ws" ADD PRIMARY KEY ("tenant_id", "p");',
    ]);
  });

  it("stores the event stream of one key under each tenant's own stream id", async () => {
    const source = sys({})
      .replace("workflow W {", "workflow W persistedAs: eventLog {")
      .replace(
        "create(w: Went) by w.p { }",
        "create(w: Went) by w.p { emit Went { p: w.p } }\n        apply(x: Went) { }",
      )
      .replace("resource st {", "resource sl { for: C, kind: eventLog, use: db }\n  resource st {")
      .replace("dataSources: [dst, st]", "dataSources: [dst, st, sl]")
      .replace("aggregate Org has crud { name: string }", "aggregate Org { name: string }");
    const files = await generateSystemFiles(source);
    const emitted = [...files.values()].find((f) => f.includes("function appendWEvents"))!;
    expect(emitted).toContain('streamId: tenant + "\\u001f" + key');
  });
});
