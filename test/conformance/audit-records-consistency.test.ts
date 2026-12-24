// Every `audit_records` writer agrees with the shared descriptor.
//
// The table is emitted by the frozen backends only: the platform-neutral DDL
// (MigrationsIR), the EF Core POCO, the JPA entity and the Dapper migration's
// CREATE TABLE.  `before` / `after` are nullable (a `create` has no
// before-state, a `destroy` has no after-state, and every writer passes `null`
// on exactly those paths).  `util/audit-records-table.ts` holds the facts and
// this gate holds the emitters to them; the rendering stays per backend, only
// the column set and the nullability are shared.

import { describe, expect, it } from "vitest";
import {
  AUDIT_RECORD_COLUMNS,
  AUDIT_RECORDS_PK,
  AUDIT_RECORDS_TABLE,
} from "../../src/util/audit-records-table.js";
import { expectEmitted } from "../_helpers/emitted.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** An audited aggregate on one backend + persistence adapter. */
const sys = (platform: string): string => `
system S {
  subdomain O {
    context O has handlers {
      aggregate Doc is changeAudited {
        name: string
        create(name: string) { name := name }
        operation rename(name: string) { name := name }
        destroy { }
      }
    }
  }
  api A has routes(of: O)
  storage pg { type: postgres }
  resource st { for: O, kind: state, use: pg }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [O]
    dataSources: [st]
    serves: A
    port: 4000
  }
}`;

const NULLABLE = AUDIT_RECORD_COLUMNS.filter((c) => c.nullable);
const NOT_NULL = AUDIT_RECORD_COLUMNS.filter((c) => !c.nullable);

describe("audit_records agrees with the shared descriptor", () => {
  it("the emitted Postgres DDL matches column-for-column", async () => {
    const files = await generateSystemFiles(sys("python"));
    const sql = [...files.entries()].find(
      ([p]) => p.includes("migrations") && !p.includes("/deployables/") && p.endsWith(".sql"),
    );
    expect(sql, "no migration emitted").toBeDefined();
    const ddl = sql![1];
    // In its context's schema: `CREATE TABLE "<schema>"."audit_records"`.
    const at = ddl.indexOf(`."${AUDIT_RECORDS_TABLE}" (`);
    expect(at, "no audit_records CREATE TABLE in the migration").toBeGreaterThan(-1);
    const table = ddl.slice(at);
    const body = table.slice(0, table.indexOf(");"));

    for (const c of AUDIT_RECORD_COLUMNS) {
      expect(body, `column '${c.column}' missing from DDL`).toContain(`"${c.column}"`);
      // The DDL spells nullability explicitly, so it can be read back exactly.
      const line = body.split("\n").find((l) => l.includes(`"${c.column}"`));
      expect(line, `no DDL line for '${c.column}'`).toBeDefined();
      if (c.nullable) {
        expect(line, `'${c.column}' should be NULL in the DDL`).toMatch(/\bNULL\b/);
        expect(line, `'${c.column}' should not be NOT NULL`).not.toMatch(/NOT NULL/);
      } else {
        expect(line, `'${c.column}' should be NOT NULL in the DDL`).toMatch(/NOT NULL/);
      }
    }
  });

  it("the .NET EF entity matches (nullable reference types)", async () => {
    const files = await generateSystemFiles(sys("dotnet"));
    const poco = expectEmitted(files, "d/Infrastructure/Persistence/AuditRecord.cs");
    // A frozen backend's entity leaves the live-only columns unmapped (#7067).
    for (const c of AUDIT_RECORD_COLUMNS.filter((x) => !x.liveOnly)) {
      const prop = c.prop[0]!.toUpperCase() + c.prop.slice(1);
      const line = poco.split("\n").find((l) => l.includes(` ${prop} `));
      expect(line, `EF property '${prop}' missing`).toBeDefined();
      // EF infers requiredness from the reference type's nullability, so `?`
      // IS the nullability declaration — a non-nullable `string` becomes a NOT
      // NULL column.  Only reference-typed (text/json) columns participate;
      // `at` is a value type (DateTime) and carries no `?`.
      if (c.type === "datetime") continue;
      expect(line!.includes("?"), `EF '${prop}': nullable should be ${c.nullable}`).toBe(
        c.nullable,
      );
    }
  });

  it("the Dapper migration's CREATE TABLE matches", async () => {
    // Dapper applies the shared migration chain (M-T2.17), so its table is the
    // MigrationsIR one — read it out of the emitted migration, the way the
    // runner will execute it.
    const files = await generateSystemFiles(sys("dotnet { persistence: dapper }"));
    const migrations = [...files.entries()]
      .filter(([p]) => /^d\/(?:[^/]+\/Infrastructure|Host)\/Migrations\//.test(p))
      .map(([, c]) => c.replace(/""/g, "").replace(/"/g, ""))
      .join("\n");
    const start = migrations.search(new RegExp(`CREATE TABLE \\w+\\.${AUDIT_RECORDS_TABLE} \\(`));
    expect(start, "no audit_records CREATE TABLE in the Dapper migrations").toBeGreaterThan(-1);
    const table = migrations.slice(start);
    const body = table.slice(0, table.indexOf(");"));

    for (const c of AUDIT_RECORD_COLUMNS) {
      const line = body.split("\n").find((l) => l.trim().startsWith(`${c.column} `));
      expect(line, `dapper column '${c.column}' missing`).toBeDefined();
      if (c.column === AUDIT_RECORDS_PK) {
        expect(body, "the PK column must be the primary key").toContain(
          `PRIMARY KEY (${AUDIT_RECORDS_PK})`,
        );
      }
      expect(
        /\bnot null\b/i.test(line!),
        `dapper '${c.column}': not-null should be ${!c.nullable}`,
      ).toBe(!c.nullable || c.column === AUDIT_RECORDS_PK);
    }
  });

  it("the descriptor itself is coherent", () => {
    // Guards the guard: a descriptor that accidentally listed everything as
    // nullable (or nothing) would make every assertion above pass trivially.
    expect(NULLABLE.length).toBeGreaterThan(0);
    expect(NOT_NULL.length).toBeGreaterThan(0);
    expect(new Set(AUDIT_RECORD_COLUMNS.map((c) => c.column)).size).toBe(
      AUDIT_RECORD_COLUMNS.length,
    );
    // The two that regressed must stay nullable — the reason this file exists.
    for (const name of ["before", "after"]) {
      expect(AUDIT_RECORD_COLUMNS.find((c) => c.column === name)?.nullable).toBe(true);
    }
  });
});
