// The row scope of a workflow's instance rows (`workflowInstanceRowScope`):
// under a tenancy every workflow on a live backend has one, whatever starts it,
// and its tenant-less rows are readable only through a header gate that reads
// token permissions alone.  What a booted backend does with it is the corpus
// fixture `workflow-instance-tenancy`; here are the gate shapes that fixture
// cannot write (a role or tenant gate is refused on a workflow a shared event
// starts), the migration of rows stored before the column, and the stream id,
// whose tenant prefix only two concurrent first appends would tell apart.

import { describe, expect, it } from "vitest";
import { renderPgStep } from "../../src/generator/sql-pg.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { workflowInstanceRowScope } from "../../src/ir/plan/route-scope.js";
import type { TableShape } from "../../src/ir/types/migrations-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildMigrations, diffSchema } from "../../src/system/migrations-builder.js";
import { memorySnapshotStore } from "../../src/system/snapshot.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

interface Shape {
  gate?: string;
  tenancy?: boolean;
  platform?: string;
  grants?: string;
}

const sys = ({ gate, tenancy = true, platform = "node", grants }: Shape) => `system S {
  roles { admin${grants ? ` grants [${grants}]` : ""} }
  user { id: string  tenantId: Org id  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    permissions { ops  wide implies ops }
    ${tenancy ? "tenancy using Org" : ""}
    context D has handlers { aggregate Org has crud { name: string } }
    context C has handlers {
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
}
language D { term Org { plural: Orgs }  term P { plural: Ps }  term W { plural: Ws } }`;

async function scope(shape: Shape) {
  const { model } = await parseString(sys(shape), { validate: false });
  const contexts = enrichLoomModel(lowerModel(model)).systems[0]!.subdomains[0]!.contexts;
  return workflowInstanceRowScope(contexts.find((c) => c.name === "C")!.workflows[0]!);
}

/** The system with one tenant-event-started workflow, whose registry does not
 *  found itself; `es` makes the workflow event-sourced. */
function eventSourcedSource(es: string): string {
  const base = sys({}).replace(
    "aggregate Org has crud { name: string }",
    "aggregate Org { name: string }",
  );
  if (!es) return base;
  return base
    .replace("workflow W {", `workflow W ${es}{`)
    .replace(
      "create(w: Went) by w.p { }",
      "create(w: Went) by w.p { emit Went { p: w.p } }\n        apply(x: Went) { }",
    )
    .replace("resource st {", "resource sl { for: C, kind: eventLog, use: db }\n  resource st {")
    .replace("dataSources: [dst, st]", "dataSources: [dst, st, sl]");
}

const OPS = "currentUser.permissions.contains(permissions.ops)";

describe("workflow instance row scope", () => {
  it("is the tenant column", async () => {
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
    [
      "the caller's org claim",
      `currentUser.tenantId == "00000000-0000-4000-8000-0000000000a1"`,
      false,
    ],
    ["the current tenant", `currentTenant == "00000000-0000-4000-8000-0000000000a1"`, false],
    ["the absence of a permission", `!${OPS}`, false],
    ["a constant", "true", false],
  ])("admits tenant-less rows through %s: %s", async (_name, gate, readable) => {
    expect((await scope({ gate }))?.tenantlessReadable).toBe(readable);
  });
  it("refuses a context a frozen backend also hosts, naming both deployables", async () => {
    const source = sys({}).replace(
      /( {2}deployable api \{ platform: )node(.*)/,
      (line, head, tail) =>
        `${line}\n${head.replace("api", "other")}java${tail.replace("8080", "8081")}`,
    );
    const { model } = await parseString(source, { validate: false });
    const hit = validateLoomModel(enrichLoomModel(lowerModel(model))).find(
      (d) => d.code === "loom.tenancy-workflow-mixed-hosts",
    );
    expect(hit?.message).toContain("deployable 'api' and deployable 'other'");
  });
  it("treats a permission a role grants, or one implying it is granted, as the role's", async () => {
    expect((await scope({ gate: OPS, grants: "ops" }))?.tenantlessReadable).toBe(false);
    expect((await scope({ gate: OPS, grants: "wide" }))?.tenantlessReadable).toBe(false);
  });
});

describe("the instance table's key", () => {
  // `migration-evolution.test.ts` runs the generation over stored instances.
  it("takes the tenant on an existing table, and refuses a stored instance", async () => {
    const loom = await buildLoomModel(eventSourcedSource(""));
    const { next } = buildMigrations(loom.systems[0]!, memorySnapshotStore()).find(
      (m) => m.module === "C",
    )!;
    const now = next.tables.find((t) => t.name === "ws")!;
    const before: TableShape = {
      ...now,
      columns: now.columns.filter((c) => c.name !== "tenant_id"),
      primaryKey: ["p_id"],
      indexes: [],
    };
    const steps = diffSchema({ ...next, tables: [before] }, { ...next, tables: [now] });
    expect(steps.map(renderPgStep)).toEqual([
      'ALTER TABLE "c"."ws" ADD COLUMN "tenant_id" UUID NULL;',
      'ALTER TABLE "c"."ws" ADD CONSTRAINT "ws_tenant_id_known" CHECK ("tenant_id" IS NOT NULL);',
      'ALTER TABLE "c"."ws" DROP CONSTRAINT "ws_tenant_id_known";',
      'ALTER TABLE "c"."ws" DROP CONSTRAINT "ws_pkey";',
      'CREATE UNIQUE INDEX "ws_key" ON "c"."ws" ("tenant_id", "p_id") NULLS NOT DISTINCT;',
    ]);
  });

  it("stores the event stream of one key under each tenant's own stream id", async () => {
    const source = eventSourcedSource("persistedAs: eventLog ");
    const files = await generateSystemFiles(source);
    const emitted = [...files.values()].find((f) => f.includes("function appendWEvents"))!;
    expect(emitted).toContain('streamId: (tenant ?? "") + "\\u001f" + key');
  });
});
