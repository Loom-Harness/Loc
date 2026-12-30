// What the operator jobs of a deployable delete (`src/ir/plan/ops-jobs.ts`).
// That the jobs delete exactly that is booted (`test/behavioral/ops-jobs.mjs`);
// here every tenancy model of the corpus says which tables are a tenant's, so a
// new kind of tenant table is not left out unseen and a shared one not taken.

import { describe, expect, it } from "vitest";
import { chainHistories } from "../../src/ir/plan/migration-chains.js";
import { agedTables, tenantPurge } from "../../src/ir/plan/ops-jobs.js";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import type { DeployableIR, EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { unrecordedMigrations } from "../../src/system/migration-chain.js";
import { buildMigrations } from "../../src/system/migrations-builder.js";
import { memorySnapshotStore } from "../../src/system/snapshot.js";
import { buildLoomModel, systemContexts } from "../_helpers/ir.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";

type Purge = ReturnType<typeof tenantPurge> & { aged: string[]; columns: Map<string, string[]> };

/** The purge of each deployable of `loom` that serves a tenancy. */
function purgesOf(loom: EnrichedLoomModel): Purge[] {
  const declared = loom.systems[0]!;
  const migrations = unrecordedMigrations(buildMigrations(declared, memorySnapshotStore()));
  return declared.deployables.flatMap((d) => {
    const sys = deployableView(declared, d);
    const contexts = systemContexts(sys).filter((c) => d.contextNames.includes(c.name));
    if (!sys.tenancy || contexts.length === 0) return [];
    const own = migrations.filter((m) =>
      m.chain === "context" ? d.contextNames.includes(m.module) : m.module === d.name,
    );
    return [purgeOf(sys, d, contexts, own)];
  });
}

function purgeOf(
  sys: ReturnType<typeof deployableView>,
  d: DeployableIR,
  contexts: ReturnType<typeof systemContexts>,
  migrations: ReturnType<typeof unrecordedMigrations>,
): Purge {
  const histories = chainHistories(sys, migrations);
  const columns = new Map(
    histories.flatMap((h) =>
      h.migrations.at(-1)!.next.tables.map((t) => [t.name, t.columns.map((c) => c.name)] as const),
    ),
  );
  return {
    ...tenantPurge(sys, contexts, histories, systemTablesOf(d)),
    aged: agedTables(histories).map((t) => t.table.name),
    columns,
  };
}

const names = (tables: readonly { table: { name: string } }[]): string[] =>
  tables.map((t) => t.table.name).sort();

const model = (body: string, terms: string): string => `
system S {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    context C has handlers {
      aggregate Org is softDeletable has crud(updateOnly: true) { name: string }
      policy { write Org requires currentUser.tenantId == "00000000-0000-4000-8000-0000000000a1" }
      ${body}
    }
  }
  api DApi has routes(of: D)
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  deployable d {
    platform: node  contexts: [C]  dataSources: [s]
    serves: DApi  port: 3000  auth: required  tenant: user.tenantId
  }
}
language Domain { term Org { plural: Orgs }  ${terms} }`;

describe("the tenant purge", () => {
  it("takes a table by what the model says of its rows, not by its columns", async () => {
    const [p] = purgesOf(
      await buildLoomModel(
        model(
          `aggregate Invoice is tenantOwned has crud { number: string }
           aggregate Listing has crud { tenant: Org id  filter this.tenant == currentTenant }
           aggregate AuditRecord has crud { note: string }`,
          "term Invoice { plural: Invoices } term Listing { plural: Listings } term AuditRecord { plural: AuditRecords }",
        ),
      ),
    );
    expect(p!.columns.get("listings")).toContain("tenant_id");
    expect(names(p!.purged)).toEqual(["__idempotency_key", "invoices"]);
    expect(names(p!.kept)).toEqual(expect.arrayContaining(["listings", "orgs", "audit_records"]));
    // An author's own `AuditRecord` is not the audit trail.
    expect(p!.aged).not.toContain("audit_records");
  });

  it("covers every tenant table of the corpus, and leaves only history", async () => {
    let models = 0;
    const missed: string[] = [];
    for (const f of CORPUS.filter((row) => row.backends.includes("node"))) {
      const source = corpusSourceFor(f.id, "node");
      if (!/\btenancy using\b/.test(source)) continue;
      const loom = await buildLoomModel(source);
      models++;
      for (const p of purgesOf(loom)) {
        const kept = names(p.kept).filter((t) => !p.aged.includes(t));
        for (const t of kept)
          if (p.columns.get(t)!.includes("tenant_id")) missed.push(`${f.id}: ${t}`);
        // Nothing of the audit retention is deleted with the tenant.
        expect(
          names(p.purged).filter((t) => p.aged.includes(t)),
          f.id,
        ).toEqual([]);
      }
    }
    expect(models).toBeGreaterThan(20);
    expect(missed).toEqual([]);
  }, 300_000);
});
