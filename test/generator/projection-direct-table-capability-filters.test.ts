// A DIRECT-TABLE query-time projection (a whole-table or grouped aggregation)
// reads the source table without going through the repository — that is the
// point of the shape: the aggregation pushes down to SQL and materialises no
// rows.  Until this suite existed it also skipped the source aggregate's
// CAPABILITY filters, which the repository-sourced arm of the very same feature
// applies for free (it reads through the synthesised `repo.<proj>()` find).
//
// That is a SILENT WRONG ANSWER, not a broken build: `count()` over a
// `softDeletable` aggregate counted its soft-deleted rows, and over a
// `tenantOwned` one counted every tenant's — while `.all` on the same aggregate
// answered correctly.  One feature, two arms, two different numbers.
//
// Per-backend disposition, verified by generating the same source:
//   node/drizzle, node/mikroorm, python  — the filter must be in the emitted
//     direct-table read (these three build the WHERE themselves).
//   java        — correct by construction: `@SQLRestriction` sits on the entity,
//     so Hibernate applies it to the JPQL aggregation too.
//   dotnet/efcore — correct by construction: `HasQueryFilter` applies to the
//     LINQ aggregation.
//   dotnet/dapper — NOT covered here: its raw-Npgsql arm has the same omission
//     and is out of this change's scope (reported as follow-up).

import { describe, expect, it } from "vitest";
import { inlineDapperScope } from "../_helpers/dapper-scope.js";
import { inlineDrizzleScope } from "../_helpers/drizzle-scope.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** `softDeletable` contributes a NON-principal filter (`!this.isDeleted`). */
const softDeleteSystem = (platform: string) => `
  system ProjSys {
    subdomain Sales {
      context Orders {
        aggregate Order with crudish, softDeletable {
          code: string
          total: money
        }
        repository Orders for Order { }
        projection OrderVolume {
          total: int
          from Order as o
          select total = count()
        }
        projection ByCode {
          code: string
          total: int
          from Order as o
          group by o.code
          select code = o.code, total = count()
        }
      }
    }
    api SalesApi from Sales
    storage pg { type: postgres }
    resource ordersState { for: Orders, kind: state, use: pg }
    deployable api {
      platform: ${platformSource(platform)}
      contexts: [Orders]
      dataSources: [ordersState]
      serves: SalesApi
      port: 3001
    }
  }
`;

/** `tenantOwned` contributes a PRINCIPAL filter, and `ignoring *` must drop it. */
const tenancySystem = (platform: string) => `
  system ProjTSys {
    user { id: guid  tenantId: string }
    tenancy by user.tenantId of Org
    subdomain Sales {
      context Orders {
        aggregate Order with crudish, tenantOwned {
          code: string
          total: money
        }
        aggregate Org with crudish {
          name: string
          implements tenantRegistry
        }
        repository Orders for Order { }
        repository Orgs for Org { }
        projection OrderVolume {
          total: int
          from Order as o
          select total = count()
        }
        projection AllVolume {
          total: int
          from Order as o ignoring *
          select total = count()
        }
        policy { write Org requires currentUser.isSystem }
      }
    }
    api SalesApi from Sales
    storage pg { type: postgres }
    resource ordersState { for: Orders, kind: state, use: pg }
    deployable api {
      platform: ${platformSource(platform)}
      contexts: [Orders]
      dataSources: [ordersState]
      serves: SalesApi
      port: 3001
      auth: required
    }
  }
`;

async function fileContaining(src: string, needle: string): Promise<string> {
  const files = await generateSystemFiles(src);
  for (const [path, body] of files) {
    if (path.includes(needle)) return inlineDrizzleScope(files, inlineDapperScope(body));
  }
  return "";
}

describe("direct-table projection — node (Hono/Drizzle)", () => {
  it("ANDs the capability filter into the whole-table AND grouped aggregation", async () => {
    const f = await fileContaining(softDeleteSystem("node"), "query-projections");
    expect(f).toContain(
      "db.select({ total: count() }).from(schema.orders).where(not(eq(schema.orders.isDeleted, true)))",
    );
    expect(f).toContain(
      ".from(schema.orders).where(not(eq(schema.orders.isDeleted, true))).groupBy(schema.orders.code)",
    );
  });

  it("scopes a tenantOwned source to the caller, and honours `ignoring *`", async () => {
    const f = await fileContaining(tenancySystem("node"), "query-projections");
    expect(f).toContain(
      "db.select({ total: count() }).from(schema.orders).where(eq(schema.orders.tenantId, requireCurrentUser().operatingOrg))",
    );
    // The scope helper needs its import — an undefined name would not compile,
    // which is how a filter that is applied differs from one that is merely
    // rendered; the ambient accessor is imported by the helper module.
    expect(f).toContain(`from "./read-scopes";`);
    // `ignoring *` drops the capability predicate for that read ONLY.
    expect(f).toContain("db.select({ total: count() }).from(schema.orders);");
  });
});

describe("direct-table projection — node (Hono/MikroORM)", () => {
  const mikro = "node { persistence: mikroorm }";

  it("applies the source's schema filters to the QueryBuilder read", async () => {
    const f = await fileContaining(softDeleteSystem(mikro), "query-projections");
    // Two direct-table reads (whole-table + grouped), each applying the filters
    // the Order schema declares — a QueryBuilder is not filtered by itself.
    expect([...f.matchAll(/await qb\.applyFilters\(\{\}\);/g)].length).toBe(2);
    expect(f).not.toContain("isDeleted");
    const entities = await fileContaining(softDeleteSystem(mikro), "host/entities");
    expect(entities).toContain('"softDeletable": { name: "softDeletable"');
  });

  it("scopes a tenantOwned source to the caller, and honours `ignoring *`", async () => {
    const f = await fileContaining(tenancySystem(mikro), "query-projections");
    // The scoped read applies every filter; the `ignoring *` read switches the
    // tenant one off by name.
    expect(f).toContain("await qb.applyFilters({});");
    expect(f).toContain('await qb.applyFilters({ "tenantOwned": false });');
    expect(f).not.toContain("requireCurrentUser");
    expect(f).not.toContain("qb.where(");
  });
});

describe("direct-table projection — python (FastAPI/SQLAlchemy)", () => {
  // The read-scope hook adds the source's restrictions to every ORM SELECT of
  // its row class, the aggregation's `select_from` included.
  it("hosts the capability filter in the read-scope hook the aggregation selects ride", async () => {
    const files = await generateSystemFiles(softDeleteSystem("python"));
    const pick = (n: string): string => [...files].find(([k]) => k.includes(n))?.[1] ?? "";
    expect(pick("app/db/read_scope.py")).toContain(
      "with_loader_criteria(OrderRow, lambda cls: not_(cls.is_deleted), include_aliases=True)",
    );
    const f = pick("query_projections_routes");
    expect(f).toContain("select(func.count()).select_from(OrderRow))).one()");
    expect(f).not.toContain("is_deleted");
  });

  it("scopes a tenantOwned source to the caller, and honours `ignoring *`", async () => {
    const files = await generateSystemFiles(tenancySystem("python"));
    const pick = (n: string): string => [...files].find(([k]) => k.includes(n))?.[1] ?? "";
    expect(pick("app/db/read_scope.py")).toContain(
      "with_loader_criteria(OrderRow, (OrderRow.tenant_id == user.operating_org), include_aliases=True)",
    );
    const f = pick("query_projections_routes");
    expect(f).toContain("select(func.count()).select_from(OrderRow))).one()");
    // The bypassed read names the wildcard the hook drops it for.
    expect(f).toContain(
      'select(func.count()).select_from(OrderRow).execution_options(ignoring=frozenset({"*"}))',
    );
  });
});

describe("direct-table projection — backends where the filter is entity-level", () => {
  it("java carries it as @SQLRestriction on the entity, so the JPQL aggregation inherits it", async () => {
    const files = await generateSystemFiles(softDeleteSystem("java"));
    const all = [...files.values()].join("\n");
    expect(all).toContain('@SQLRestriction("not (is_deleted)")');
    expect(all).toContain("select count(e) from Order e");
  });

  it("dotnet/efcore carries it as HasQueryFilter, so the LINQ aggregation inherits it", async () => {
    const files = await generateSystemFiles(softDeleteSystem("dotnet"));
    const all = [...files.values()].join("\n");
    expect(all).toContain('builder.HasQueryFilter("IsDeletedFilter", x => !x.IsDeleted);');
    expect(all).toContain("_db.Orders.AsNoTracking()");
  });
});
