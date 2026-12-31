// Census: every table a model gives a live deployable is in exactly one tenant
// class (`src/ir/plan/tenant-tables.ts`), its `tenant_id` column agrees with the
// class, and no other source file decides whose rows a table holds from the
// column's name.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chainHistories } from "../../src/ir/plan/migration-chains.js";
import { systemTablesOf } from "../../src/ir/plan/system-tables.js";
import {
  contextTenantTables,
  systemTableClass,
  type TableTenancy,
} from "../../src/ir/plan/tenant-tables.js";
import type { EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import type { TableShape } from "../../src/ir/types/migrations-ir.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { unrecordedMigrations } from "../../src/system/migration-chain.js";
import { buildMigrations } from "../../src/system/migrations-builder.js";
import { memorySnapshotStore } from "../../src/system/snapshot.js";
import { SYSTEM_TABLE_PLACEMENT } from "../../src/util/system-table-placement.js";
import { TENANT_COLUMN } from "../../src/util/tenant-names.js";
import { dropTsComments } from "../../src/util/ts-scan.js";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { buildLoomModel, systemContexts } from "../_helpers/ir.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";

interface Classified {
  readonly where: string;
  readonly table: TableShape;
  readonly tenancy: TableTenancy | undefined;
}

/** Every table of the live deployables of `loom` that serve a tenancy. */
function classified(name: string, loom: EnrichedLoomModel): Classified[] {
  return loom.systems.flatMap((declared) => {
    const migrations = unrecordedMigrations(buildMigrations(declared, memorySnapshotStore()));
    return declared.deployables.flatMap((d) => {
      const sys = deployableView(declared, d);
      if (!sys.tenancy || SYSTEM_TABLE_PLACEMENT[d.platform] !== "deployableSchema") return [];
      const contexts = systemContexts(sys).filter((c) => d.contextNames.includes(c.name));
      const own = migrations.filter((m) =>
        m.chain === "context" ? d.contextNames.includes(m.module) : m.module === d.name,
      );
      return chainHistories(sys, own).flatMap((h) => {
        const ctx = contexts.find((c) => c.name === h.name);
        const byName = h.kind === "context" && ctx ? contextTenantTables(ctx, sys) : undefined;
        return (h.migrations.at(-1)?.next.tables ?? []).map((table) => ({
          where: `${name}: ${h.name}.${table.name}`,
          table,
          tenancy: byName
            ? byName.get(table.name)
            : { class: systemTableClass(table.name, systemTablesOf(d), sys) },
        }));
      });
    });
  });
}

/** What is wrong with the tenant column of a classified table, if anything. */
function mismatch(classified: Classified): string[] {
  const { where, table, tenancy } = classified;
  if (!tenancy) return [`${where}: in no class`];
  if (tenancy.parentTables !== undefined && tenancy.class === "tenant") {
    const open = tenancy.parentTables.filter(
      (owner) =>
        table.foreignKeys.find((fk) => fk.refTable === owner)?.tenantColumn !== TENANT_COLUMN,
    );
    if (open.length > 0)
      return [`${where}: its key to '${open.join("', '")}' leaves the tenant out`];
  }
  const column = table.columns.find((c) => c.name === TENANT_COLUMN);
  // Shared data may declare a field stored in a column of that name; the runtime
  // declares none.
  if (tenancy.class === "none")
    return column && table.name.startsWith("__")
      ? [`${where}: 'none' with a ${TENANT_COLUMN}`]
      : [];
  if (!column) return [`${where}: '${tenancy.class}' without a ${TENANT_COLUMN} column`];
  const out: string[] = [];
  if (column.type.kind !== "uuid") out.push(`${where}: ${column.type.kind}`);
  if (column.nullable !== (tenancy.class === "mixed"))
    out.push(`${where}: '${tenancy.class}' and ${column.nullable ? "nullable" : "NOT NULL"}`);
  return out;
}

/** A tenancy whose context stores a file and a lineage, which no corpus model has. */
const FILES = `system Files {
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    tenancy using Org
    context D has handlers { aggregate Org has crud { name: string } }
    context C has handlers {
      aggregate Paper is tenantOwned, has crud { doc: File?  total: int provenanced = 0 }
    }
  }
  api A has routes(of: M)
  storage db { type: postgres }
  storage disk { type: localDisk }
  resource dst { for: D, kind: state, use: db }
  resource st { for: C, kind: state, use: db }
  resource files { for: C, kind: objectStore, use: disk }
  deployable d {
    platform: node  contexts: [D, C]  resources: [dst, st, files]  serves: A
    port: 4000  auth: required  tenant: user.tenantId
  }
}
language L { term Org { plural: Orgs }  term Paper { plural: Papers } }`;

/** The tables of a live runtime whose rows name a tenant.  A row change is recorded
 *  as an `AuditEntry` there, an aggregate like any other. */
const RUNTIME = ["__idempotency_key", "__outbox", "__upload", "provenance_records"];

const corpus = async (): Promise<Classified[]> => {
  const out: Classified[] = classified("files", await buildLoomModel(FILES));
  for (const f of CORPUS) {
    const source = corpusSourceFor(f.id, "node");
    if (!source.includes("tenancy using")) continue;
    out.push(...classified(f.id, await buildLoomModel(source)));
  }
  return out;
};

/** Files that may compare a column's name with the tenant column, each with why it
 *  does not decide whose rows the table holds. */
const COMPARERS: Record<string, string> = {
  "src/generator/typescript/emit/mikroorm-entities.ts":
    "types the property of the delivery table's column, which holds no tenant's rows alone",
  "src/system/migrations-builder.ts":
    "types the column, and indexes it where the reads compare it (`tableReadsByTenant`)",
};

/** Differences filed as issues.  Each must still be there: a fix deletes its line. */
const FILED: readonly string[] = [
  // #9161: a column only the subtypes declare is nullable in their shared table.
  "base-reference: Crm.parties: 'tenant' and nullable",
  "value-object-reference: Crm.parties: 'tenant' and nullable",
];

describe("tenant tables census", () => {
  it("every table of the corpus is in one class, and its tenant column agrees", async () => {
    const all = await corpus();
    expectReach("classified tables", all.length, 300);
    const reached = new Set(
      all.map((c) => `${c.tenancy?.class}${c.tenancy?.parentTables ? " child" : ""}`),
    );
    expect([...reached].sort()).toEqual(["mixed", "none", "tenant", "tenant child"]);
    const names = new Set(all.map((c) => c.table.name));
    expect(RUNTIME.filter((t) => !names.has(t))).toEqual([]);
    expect(all.flatMap(mismatch)).toEqual(FILED);
  }, 120_000);

  it("no other file decides it from the column's name", () => {
    const files = liveSourceFiles("src");
    expectReach("live source files", files.length, 1000);
    const compares = (f: string): boolean =>
      /(?:[=!]==?|\bhas\()\s*(?:TENANT_COLUMN|"tenant_id")/.test(
        dropTsComments(fs.readFileSync(path.join(REPO_ROOT, f), "utf8")),
      );
    expect(
      files.filter(compares),
      "ask `contextTenantTables` / `systemTenantClass` (src/ir/plan/tenant-tables.ts)",
    ).toEqual(Object.keys(COMPARERS));
  });
});
