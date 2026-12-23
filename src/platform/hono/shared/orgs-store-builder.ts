// `platform/orgs.store.ts`: what the platform asks the tenancy registry before a
// request has entered a tenant, and the record of an entry into another tenant.
//
//   openOrgs(db, systemScope("…")).isClosed(tenant)       // the row is soft-deleted
//   openOrgs(db, systemScope("…")).recordEntry(…)      // the access record
//   orgReadable(db, tenant)                               // the caller can read the row
//
// The first two name the table directly: no caller has entered a tenant yet, and
// the registry's read scope hides the very row a closed tenant is.  `orgReadable` is
// the opposite question, so it runs under the registry's read scope as the
// principal of the frame it is asked in.  Which of them a request needs, and in
// what order, is the plan's (`src/ir/plan/org-admission.ts`, `closed-tenant.ts`).

import { UUID_PATTERN } from "../../../generator/_auth/claim-decode.js";
import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import {
  accessRecordParams,
  accessRecordStatements,
  accessRecordTableSql,
} from "../../../generator/_persistence/access-record-sql.js";
import { registryTableSql } from "../../../generator/_persistence/registry-table.js";
import { rowClassOf } from "../../../generator/typescript/emit/mikroorm-entities.js";
import { mikroFilterOption } from "../../../generator/typescript/emit/mikroorm-schema-filters.js";
import { barrel, repositoryModule } from "../../../generator/typescript/layout.js";
import { drizzleScopeFnName } from "../../../generator/typescript/repository-find-predicate.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { ClosableRegistry } from "../../../ir/plan/closed-org.js";
import type { OrgAdmission } from "../../../ir/plan/org-admission.js";
import type { EnrichedAggregateIR, SystemIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, plural, snake } from "../../../util/naming.js";

export interface OrgsStoreOptions {
  readonly sys: SystemIR;
  readonly usingMikro: boolean;
  /** Set when a tenant can be closed on this deployable. */
  readonly closable: ClosableRegistry | undefined;
  /** Set when the deployable admits a tenant other than the caller's own. */
  readonly admission: OrgAdmission | undefined;
}

export function renderOrgsStore(o: OrgsStoreOptions): string {
  const methods = [
    ...(o.closable ? isClosed(o.sys, o.closable, o.usingMikro) : []),
    ...(o.admission?.recorded ? recordEntry(o.sys, o.usingMikro) : []),
  ];
  return lines(
    "// Auto-generated — the tenancy registry, read before a request is in a tenant.",
    "",
    `const ORG_ID = /${UUID_PATTERN}/i;`,
    "",
    ...(methods.length > 0
      ? [
          `export function openOrgs(db: ${TT.Db}, _within: ${TT.SystemScope}) {`,
          `  const conn = ${T.sqlOf}<${o.usingMikro ? TT.EntityManager : TT.NodePgDatabase}>(db);`,
          "  return {",
          ...methods,
          "  };",
          "}",
          "",
        ]
      : []),
    ...(o.admission ? orgReadable(o.sys, o.admission, o.usingMikro) : []),
  );
}

function isClosed(sys: SystemIR, plan: ClosableRegistry, usingMikro: boolean): string[] {
  const closed =
    plan.aggregate.savingShape === "document"
      ? `("data"->>'${plan.closedField}')::boolean`
      : `"${snake(plan.closedField)}"`;
  const text = (org: string): string =>
    `select 1 from ${registryTableSql(sys)} where "id" = ${org} and ${closed} limit 1`;
  const rows = usingMikro
    ? `(await conn.getConnection().execute(${JSON.stringify(text("?"))}, [org], "all", conn.getTransactionContext())) as unknown[]`
    : `(await conn.execute(${T.sql}\`${text("${org}")}\`)).rows as unknown[]`;
  return [
    "    /** The tenant's registry row is soft-deleted.  A tenant with no row is not closed. */",
    "    async isClosed(org: string): Promise<boolean> {",
    "      if (!ORG_ID.test(org)) return false;",
    `      const found = ${rows};`,
    "      return found.length > 0;",
    "    },",
  ];
}

/** One transaction holding an advisory lock on the (tenant, actor, reason, UTC day)
 *  key, so two concurrent first entries of a day make one row. */
function recordEntry(sys: SystemIR, usingMikro: boolean): string[] {
  const table = accessRecordTableSql(sys);
  if (!table) return [];
  const st = accessRecordStatements(table);
  const text = (t: string, param: string): string => t.replace(/\{(org|actor|reason)\}/g, param);
  const run = (t: string, mode: string): string =>
    usingMikro
      ? `connection.execute(${JSON.stringify(text(t, "?"))}, [${accessRecordParams(t).join(", ")}], "${mode}", em.getTransactionContext())`
      : `tx.execute(${T.sql}\`${text(t, "${$1}")}\`)`;
  return [
    "    /** Record that `actor` entered `org`, giving `reason`: one row per day, counted. */",
    "    async recordEntry(actor: string, org: string, reason: string): Promise<void> {",
    ...(usingMikro
      ? [
          "      await conn.fork().transactional(async (em) => {",
          "        const connection = em.getConnection();",
        ]
      : ["      await conn.transaction(async (tx) => {"]),
    `        await ${run(st.lock, "run")};`,
    `        const updated = (await ${run(st.update, "all")})${usingMikro ? "" : ".rows"} as unknown[];`,
    `        if (updated.length === 0) await ${run(st.insert, "run")};`,
    "      });",
    "    },",
  ];
}

function orgReadable(sys: SystemIR, plan: OrgAdmission, usingMikro: boolean): string[] {
  const { registry } = plan;
  const conn = `${T.sqlOf}<${usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`}>(db)`;
  const read = (): string => {
    // A document's read scope is evaluated in its repository.  Its tenancy filter
    // cannot be left out there, so without a claim only a registry rung admits; a
    // membership, the other admission, reads the registry in SQL and is refused
    // on a document (`loom.exists-unsupported`).
    if (registry.savingShape === "document") {
      const repository = ref(
        tsNamed(repositoryModule(registry.name), `${registry.name}Repository`),
      );
      return `(await new ${repository}(${conn}, ${T.NoopDomainEventDispatcher}).findById(${T.Ids}.${registry.name}Id(org))) !== null`;
    }
    if (usingMikro) {
      const filters = plan.ignoresTenancyFilter ? withoutTenancy(sys, registry.name) : null;
      const row = ref(tsNamed(barrel("entities"), rowClassOf(registry.name)));
      return `(await ${conn}.fork().findOne(${row}, { id: org }${filters ? `, { ${filters} }` : ""})) !== null`;
    }
    const table = `${T.schema}.${lowerFirst(plural(registry.name))}`;
    const scope = ref(tsNamed(barrel("read-scopes"), drizzleScopeFnName(registry)));
    const bypass = plan.ignoresTenancyFilter ? '{ ignoring: ["tenancy"] }' : "";
    return `(await ${conn}.select({ id: ${table}.id }).from(${table}).where(${T.and}(${T.eq}(${table}.id, org), ${scope}(${bypass}))).limit(1)).length > 0`;
  };
  return [
    "/** The principal of the frame this runs in can read the tenant's registry row. */",
    `export async function orgReadable(db: ${TT.Db}, org: string): Promise<boolean> {`,
    "  if (!ORG_ID.test(org)) return false;",
    `  return ${read()};`,
    "}",
    "",
  ];
}

/** MikroORM's `filters:` option that turns the registry's tenancy filter off. */
function withoutTenancy(sys: SystemIR, registry: string): string | null {
  const pool = sys.subdomains.flatMap((sd) => sd.contexts.flatMap((c) => c.aggregates));
  const agg = pool.find((a) => a.name === registry);
  return agg
    ? mikroFilterOption(agg as EnrichedAggregateIR, pool as EnrichedAggregateIR[], {
        bypassCaps: ["tenancy"],
      })
    : null;
}
