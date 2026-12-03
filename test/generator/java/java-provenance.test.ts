// Provenance runtime on the Java / Spring backend (provenance.md).  Ported from
// the Hono / .NET runtime: a provenanced field gets a co-located
// `<field>_provenance` jsonb column + per-write lineage capture + a
// provenance_records flush in the @Transactional save + wire-DTO exposure.
// This drives the whole `generateSystems` pipeline and asserts the emitted
// Java constructs.  Mirror of test/generator/dotnet/dotnet-provenance-audit.test.ts.

import { describe, expect, it } from "vitest";
import { generateEvolvedSystemFiles, generateSystemFiles } from "../../_helpers/generate.js";

const SOURCE = `
system Shop {
  subdomain Core {
    context Ordering {
      aggregate Order {
        quantity: int
        unitPrice: int
        discount: int
        total: int provenanced
        status: string

        operation reprice(qty: int, price: int) {
          total := qty * price - discount
        }
        operation cancel() {
          status := "cancelled"
        }
      }
      repository Orders for Order { }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Ordering, kind: state, use: pg }
  deployable api { platform: java, contexts: [Ordering], dataSources: [ordersState], port: 8080 }
}
`;

let cache: Map<string, string> | undefined;
async function files(): Promise<Map<string, string>> {
  if (cache) return cache;
  cache = await generateSystemFiles(SOURCE);
  return cache;
}

/** The single emitted Java file whose path ends with `<name>` (the layout
 *  adapter owns the package directory, so match on the leaf). */
async function file(name: string): Promise<string> {
  const f = await files();
  const key = [...f.keys()].find((k) => k.endsWith(name));
  expect(key, `expected an emitted file ending '${name}'`).toBeDefined();
  return f.get(key!)!;
}

describe("java provenance runtime", () => {
  it("emits the provenance_records JPA entity + Spring Data repository", async () => {
    const entity = await file("/infrastructure/persistence/ProvenanceRecord.java");
    expect(entity).toContain("@Entity");
    expect(entity).toContain('@Table(name = "provenance_records")');
    expect(entity).toContain('@Column(name = "trace_id")');
    expect(entity).toContain("@JdbcTypeCode(SqlTypes.JSON)");
    const repo = await file("/infrastructure/persistence/ProvenanceRecordRepository.java");
    expect(repo).toContain(
      "interface ProvenanceRecordRepository extends JpaRepository<ProvenanceRecord, String>",
    );
  });

  it("flushes the lineage buffer into provenance_records inside the @Transactional save", async () => {
    const repo = await file("/OrderRepositoryImpl.java");
    expect(repo).toContain("@Transactional");
    expect(repo).toContain("var __prov = aggregate.drainProv();");
    expect(repo).toContain("for (var __lin : __prov) {");
    expect(repo).toContain("provenanceRecords.save(new ProvenanceRecord(");
    // provenance_recorded (debug) announced once per non-empty flush
    expect(repo).toContain(
      'CatalogLog.event("provenance_recorded", "debug", "aggregate", "Order", "count", __prov.size());',
    );
    // drained AFTER the jpa.save (same @Transactional method) and stamped with
    // the ambient request-context ids.
    expect(repo).toContain("RequestContext.correlationId()");
    expect(repo).toContain("RequestContext.scopeId()");
    expect(repo).toContain("RequestContext.actorId()");
    expect(repo).toContain("RequestContext.parentId()");
    expect(repo.indexOf("jpa.save(aggregate)")).toBeLessThan(repo.indexOf("drainProv"));
  });

  it("takes the co-located column and the history table from the MigrationsIR chain", async () => {
    const f = await files();
    const migrations = [...f.keys()].filter((k) => /db\/migration\/V[^/]+\.sql$/.test(k));
    // Only the chains' own generations — no far-future late migration for
    // Flyway to find out of order: the deployable's carries the history table.
    expect(migrations.sort()).toEqual([
      expect.stringMatching(/__api_Initial\.sql$/),
      expect.stringMatching(/__Ordering_Initial\.sql$/),
    ]);
    const runtime = f.get(migrations[0]!)!;
    const initial = f.get(migrations[1]!)!;
    // In the resolved dataSource schema (matching the JPA @Table).
    expect(initial).toMatch(
      /CREATE TABLE "ordering"\."orders" \([^;]*"total_provenance" JSONB NULL/,
    );
    expect(runtime).toContain('CREATE TABLE "provenance_records"');
    expect(runtime).toContain('CREATE INDEX "provenance_records_correlation_idx"');
  });

  it("marking an existing field `provenanced` adds its column in a NEW Flyway version", async () => {
    const v2 = SOURCE.replace("discount: int\n", "discount: int provenanced\n");
    const before = await generateEvolvedSystemFiles([SOURCE]);
    const after = await generateEvolvedSystemFiles([SOURCE, v2]);
    const migs = (m: Map<string, string>) =>
      [...m.keys()].filter((k) => /db\/migration\/V[^/]+\.sql$/.test(k)).sort();
    // The applied V-files are untouched (Flyway checksums them) …
    for (const initial of migs(before)) expect(after.get(initial)).toBe(before.get(initial));
    const added = migs(after).filter((k) => !migs(before).includes(k));
    expect(added).toHaveLength(1);
    // … and the new one sorts above them.
    const version = (k: string) => BigInt(/\/V(\d+)\./.exec(k)![1]!);
    for (const initial of migs(before)) expect(version(added[0]!) > version(initial)).toBe(true);
    expect(after.get(added[0]!)).toContain(
      'ALTER TABLE "ordering"."orders" ADD COLUMN IF NOT EXISTS "discount_provenance" JSONB NULL;',
    );
  });
});

describe("java provenance — no-op without a provenanced field", () => {
  const PLAIN = SOURCE.replace("total: int provenanced", "total: int");

  it("keeps the SDK + flush + migration absent", async () => {
    const f = await generateSystemFiles(PLAIN);
    expect([...f.keys()].some((k) => k.endsWith("/domain/common/ProvLineage.java"))).toBe(false);
    const ddl = [...f.entries()].filter(([k]) => /db\/migration\/V[^/]+\.sql$/.test(k));
    expect(ddl.length).toBeGreaterThan(0);
    expect(ddl.some(([, sql]) => sql.includes("provenance"))).toBe(false);
    const repo = f.get([...f.keys()].find((k) => k.endsWith("/OrderRepositoryImpl.java"))!)!;
    expect(repo).not.toContain("drainProv");
    expect(repo).not.toContain("provenanceRecords");
  });
});
