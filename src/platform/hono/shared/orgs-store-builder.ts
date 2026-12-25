// `platform/orgs.store.ts`: what the platform asks the tenancy registry before a
// request has entered a tenant, and the record of an entry into another tenant.
//
//   openOrgs(db, systemScope("…")).isClosed(tenant)       // the row is soft-deleted
//   openOrgs(db, systemScope("…")).recordEntry(…)      // the access record
//   orgReadable(work, tenant)                             // its caller can read the row
//
// The first two name the table directly: no caller has entered a tenant yet, and
// the registry's read scope hides the very row a closed tenant is.  `orgReadable` is
// the opposite question, so it runs under the registry's read scope for the caller of
// its `work`.  Which of them a request needs, and in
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
import { tsTableConst } from "../../../generator/_symbols/plan.js";
import { rowClassOf } from "../../../generator/typescript/emit/mikroorm-entities.js";
import { barrel, NODE_MODULES, repositoryModule } from "../../../generator/typescript/layout.js";
import { openOnWork, STORE_WORK } from "../../../generator/typescript/open-repository.js";
import { drizzleScopeFnName } from "../../../generator/typescript/repository-find-predicate.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { ClosableRegistry } from "../../../ir/plan/closed-org.js";
import type { OrgAdmission } from "../../../ir/plan/org-admission.js";
import type { SystemIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";

export interface OrgsStoreOptions {
  readonly sys: SystemIR;
  readonly usingMikro: boolean;
  /** Set when a tenant can be closed on this deployable. */
  readonly closable: ClosableRegistry | undefined;
  /** Set when the deployable admits a tenant other than the caller's own. */
  readonly admission: OrgAdmission | undefined;
  /** The registry's database, in an app with several. */
  readonly database?: string | undefined;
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
    ...(o.admission ? orgReadable(o.admission, o.usingMikro, o.database) : []),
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
    ? `(await conn.execute(${JSON.stringify(text("?"))}, [org])) as unknown[]`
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
      ? `em.execute(${JSON.stringify(text(t, "?"))}, [${accessRecordParams(t).join(", ")}], "${mode}")`
      : `tx.execute(${T.sql}\`${text(t, "${$1}")}\`)`;
  return [
    "    /** Record that `actor` entered `org`, giving `reason`: one row per day, counted. */",
    "    async recordEntry(actor: string, org: string, reason: string): Promise<void> {",
    usingMikro
      ? "      await conn.fork().transactional(async (em) => {"
      : "      await conn.transaction(async (tx) => {",
    `        await ${run(st.lock, "run")};`,
    `        const updated = (await ${run(st.update, "all")})${usingMikro ? "" : ".rows"} as unknown[];`,
    `        if (updated.length === 0) await ${run(st.insert, "run")};`,
    "      });",
    "    },",
  ];
}

function orgReadable(
  plan: OrgAdmission,
  usingMikro: boolean,
  database: string | undefined,
): string[] {
  const { registry } = plan;
  const there = database === undefined ? "work" : `work.on(${JSON.stringify(database)})`;
  const read = (): string => {
    // A document's read scope is evaluated in its repository.
    if (registry.savingShape === "document") {
      const repository = ref(
        tsNamed(repositoryModule(registry.name), `${registry.name}Repository`),
      );
      return `(await ${openOnWork(repository)}.findById(${T.Ids}.${registry.name}Id(org))) !== null`;
    }
    if (usingMikro) {
      const row = ref(tsNamed(barrel("entities"), rowClassOf(registry.name)));
      const own = `${ref(tsNamed(NODE_MODULES.callerFilters, "managerFor"))}(${T.sqlOf}<${TT.EntityManager}>(db), work.caller)`;
      return `(await ${there}.run((db) => ${own}.findOne(${row}, { id: org }))) !== null`;
    }
    const table = `${T.schema}.${tsTableConst(registry.name)}`;
    const scope = ref(tsNamed(barrel("read-scopes"), drizzleScopeFnName(registry)));
    const conn = `${T.sqlOf}<${TT.NodePgDatabase}<typeof ${TT.schema}>>(db)`;
    return `(await ${there}.run((db) => ${conn}.select({ id: ${table}.id }).from(${table}).where(${T.and}(${T.eq}(${table}.id, org), ${scope}({ by: work.caller }))).limit(1))).length > 0`;
  };
  return [
    "/** The caller of `work` can read the tenant's registry row. */",
    `export async function orgReadable(work: ${STORE_WORK}, org: string): Promise<boolean> {`,
    "  if (!ORG_ID.test(org)) return false;",
    `  return ${read()};`,
    "}",
    "",
  ];
}
