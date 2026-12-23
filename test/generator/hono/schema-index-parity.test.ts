// Gate for D-INDEX-SUGGEST (docs/decisions).
// The Drizzle `schema.ts` and the shared migration chain must agree on the
// index set.  Loom auto-emits no performance index for a find's filter columns
// (D-INDEX-SUGGEST), so a schema index named after a filtered column is one no
// migration creates — `drizzle-kit generate`/`push` then diverges from the
// migrated database.  The plain indexes both sides carry are the FK covering
// indexes on `X id` columns.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

const SRC = `
system Acme {
  subdomain People {
    context Staff has handlers {
      aggregate Team is optimisticallyConcurrent { name: string }
      aggregate Employee is optimisticallyConcurrent {
        name: string
        kind: string
        badge: string
        team: Team id
        mentor: Team id?
        unique (badge)
      }
      criterion EmployeesByKind(kind: string) of Employee = this.kind == kind
      criterion EmployeesSeniors(k: string) of Employee = this.kind == k && this.name == "x"
      criterion EmployeesByTeam(team: Team id) of Employee = this.team == team
    }
  }
  api PeopleApi has routes(of: People)
  storage primarySql { type: postgres }
  resource sState { for: Staff, kind: state, use: primarySql }
  deployable api {
    platform: node
    contexts: [Staff]
    dataSources: [sState]
    serves: PeopleApi
    port: 3001
  }
}
`;

/** Every index NAME a migration file creates (`CREATE [UNIQUE] INDEX <name>`). */
function migrationIndexNames(files: Map<string, string>): Set<string> {
  const out = new Set<string>();
  for (const [path, body] of files) {
    if (path.endsWith("/schema.ts")) continue;
    for (const m of body.matchAll(
      /CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?"?([a-z0-9_]+)"?/g,
    )) {
      out.add(m[1]!);
    }
  }
  return out;
}

describe("hono drizzle schema — index set matches the migrations", () => {
  it("declares only indexes a migration creates, and every root FK index", async () => {
    const files = await generateSystemFiles(withPlurals(SRC));
    const schema = nodeFile(files, "api/db/schema.ts");
    expect(schema, "the drizzle schema").toBeDefined();
    const migrated = migrationIndexNames(files);
    expect(migrated.size, "migration CREATE INDEX statements").toBeGreaterThan(0);

    const declared = [...schema!.matchAll(/\b(?:index|uniqueIndex)\("([a-z0-9_]+)"\)/g)].map(
      (m) => m[1]!,
    );
    expect(declared.filter((n) => !migrated.has(n))).toEqual([]);

    // Find-filter columns carry no index on either side.
    expect(schema).not.toContain('"employees_kind_idx"');
    expect(schema).not.toContain('"employees_name_idx"');
    // The FK covering indexes do — including an FK no find filters on.
    expect(declared).toContain("employees_team_idx");
    expect(declared).toContain("employees_mentor_idx");
    expect(declared).toContain("employees_badge_uq");
  });

  it("the EF model's HasIndex set is the same FK set on dotnet", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        SRC.replace("platform: node", "platform: dotnet").replace("port: 3001", "port: 5000"),
      ),
    );
    const cfg = [...files.entries()].find(([p]) => p.endsWith("EmployeeConfiguration.cs"))?.[1];
    expect(cfg, "EmployeeConfiguration.cs").toBeDefined();
    const hasIndex = [...cfg!.matchAll(/builder\.HasIndex\(x => x\.(\w+)\)/g)].map((m) => m[1]);
    expect(hasIndex.sort()).toEqual(["Mentor", "Team"]);
  });
});

const SRC_EXTRA = `
system Acme {
  subdomain People {
    context Staff has handlers {
      aggregate Team is optimisticallyConcurrent { name: string }
      aggregate Order is optimisticallyConcurrent {
        status: string
        placedAt: datetime
        contains lines: Line[]
        entity Line { team: Team id  qty: int }
        create() requires true { }
      }
    }
  }
  api PeopleApi has routes(of: People)
  storage primarySql { type: postgres }
  resource sState {
    for: Staff, kind: state, use: primarySql,
    index: [Order.(status, placedAt), Line.qty]
  }
  deployable api {
    platform: node
    contexts: [Staff]
    dataSources: [sState]
    serves: PeopleApi
    port: 3001
  }
}
`;

describe("hono drizzle schema — part FK and manual indexes", () => {
  it("declares exactly the migration's index set", async () => {
    const files = await generateSystemFiles(withPlurals(SRC_EXTRA));
    const schema = [...files].find(([path]) => path.endsWith("/staff/schema.ts"))?.[1];
    expect(schema, "the drizzle schema").toBeDefined();
    const migrated = migrationIndexNames(files);
    const declared = new Set(
      [...schema!.matchAll(/\b(?:index|uniqueIndex)\("([a-z0-9_]+)"\)/g)].map((m) => m[1]!),
    );
    expect([...migrated].filter((n) => !declared.has(n))).toEqual([]);
    expect([...declared].filter((n) => !migrated.has(n))).toEqual([]);
    // The ones the schema used to omit: a part's `X id` FK and the manual entries.
    for (const n of ["lines_team_idx", "lines_qty_idx", "orders_status_placed_at_idx"]) {
      expect(declared.has(n), n).toBe(true);
    }
  });
});

// One corpus fixture per source of an index: the outbox's partial indexes, an
// event log's cursor, a built-in's own, an `unchecked` reference (none), a
// value object's `X id` leaf, a shared table's `X id`, and the tenant read
// index on each saving shape.
const CORPUS_SHAPES = [
  "channels-broker",
  "event-sourcing",
  "access-record",
  "audit-entry-store",
  "foreign-id-field",
  "foreign-value-home-ids",
  "vo-id-reference",
  "projection-abstract-base",
  "tenancy-registry-document",
];

describe("hono drizzle schema — every corpus shape of index", () => {
  it.each(CORPUS_SHAPES)("%s: the schema and the migrations name the same set", async (name) => {
    const files = await generateSystemFiles(corpusSourceFor(name, "node"));
    const migrated = migrationIndexNames(files);
    const declared = new Set(
      [...files]
        .filter(([path]) => path.endsWith("schema.ts"))
        .flatMap(([, text]) => [...text.matchAll(/(?:index|uniqueIndex)\("([^"]+)"\)/g)])
        .map((m) => m[1]!),
    );
    expect([...migrated].sort()).toEqual([...declared].sort());
  });
});
