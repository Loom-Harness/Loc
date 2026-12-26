// `platform/orgs.store.ts`: what the platform asks the tenancy registry before a
// request has entered a tenant, and the record of an entry into another tenant.
//
//   openOrgs(db, systemScope("…")).stateOf(tenant)        // open, closed or unknown
//   openOrgs(db, systemScope("…")).recordEntry(…)      // the access record
//   openOrgs(db, systemScope("…")).openTenants(after)  // the next tenants that are not closed
//   orgReadable(work, tenant)                             // its caller can read the row
//
// `openOrgs` names the table directly: no caller has entered a tenant yet, and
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
import type { AskedRegistry, ClosableRegistry } from "../../../ir/plan/closed-org.js";
import type { OrgAdmission } from "../../../ir/plan/org-admission.js";
import type { SystemIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";

export interface OrgsStoreOptions {
  readonly sys: SystemIR;
  readonly usingMikro: boolean;
  /** Set when this deployable asks whether a tenant may be entered. */
  readonly asked: AskedRegistry | undefined;
  /** Set when the deployable admits a tenant other than the caller's own. */
  readonly admission: OrgAdmission | undefined;
  /** Set when a body hosted here loops over every tenant (`for o in Org.all()`);
   *  `closable` when one can be closed. */
  readonly listsTenants?: { readonly closable: ClosableRegistry | undefined } | undefined;
  /** The registry's database, in an app with several. */
  readonly database?: string | undefined;
}

/** How many tenants the loop over all of them reads at a time. */
const TENANT_PAGE = 200;

export function renderOrgsStore(o: OrgsStoreOptions): string {
  const methods = [
    ...(o.asked ? stateOf(o.sys, o.asked, o.usingMikro) : []),
    ...(o.admission?.recorded ? recordEntry(o.sys, o.usingMikro) : []),
    ...(o.listsTenants ? openTenants(o.sys, o.listsTenants.closable, o.usingMikro) : []),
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

/** The condition of a registry row whose tenant is closed. */
function closedSql(plan: ClosableRegistry): string {
  return plan.aggregate.savingShape === "document"
    ? `("data"->>'${plan.closedField}')::boolean`
    : `"${snake(plan.closedField)}"`;
}

/** `platform/every-tenant.ts`: the tenants of `for o in Org.all()`
 *  (`src/ir/plan/tenant-loop.ts`).  It makes its own system scope, as
 *  `claimDelivery` does, so the reaction that loops opens none.  `database` names
 *  the registry's database on a deployable with several: the reaction's
 *  transaction may be on another. */
export function renderEveryTenant(database: string | undefined): string {
  const on = database === undefined ? "work" : `work.on(${JSON.stringify(database)})`;
  return lines(
    "// Auto-generated — the tenants a job works through, one after another.",
    "",
    "/** The id of every tenant that is not closed, in id order, read with the caller's",
    " *  `work`.  Paged by key, not by offset: the loop's body runs between two pages,",
    " *  on the same transaction, so no cursor stays open and a tenant closed or",
    " *  founded meanwhile moves no page. */",
    `export async function* everyTenant(work: ${STORE_WORK}): AsyncGenerator<{ id: string }> {`,
    "  let after: string | undefined;",
    "  for (;;) {",
    "    const from = after;",
    `    const page = await ${on}.run((db) => ${T.openOrgs}(db, ${T.systemScope}("a job for every tenant")).openTenants(from));`,
    "    yield* page;",
    `    if (page.length < ${TENANT_PAGE}) return;`,
    "    after = page[page.length - 1]!.id;",
    "  }",
    "}",
    "",
  );
}

/** One page of the tenants that are not closed.  Only the id leaves the store. */
function openTenants(
  sys: SystemIR,
  closable: ClosableRegistry | undefined,
  usingMikro: boolean,
): string[] {
  const open = closable ? [`not coalesce(${closedSql(closable)}, false)`] : [];
  const text = (after: string | undefined): string => {
    const where = [...open, ...(after === undefined ? [] : [`"id" > ${after}`])];
    return (
      `select "id" from ${registryTableSql(sys)}` +
      `${where.length > 0 ? ` where ${where.join(" and ")}` : ""} order by "id" limit ${TENANT_PAGE}`
    );
  };
  const run = (after: boolean): string =>
    usingMikro
      ? `conn.execute(${JSON.stringify(text(after ? "?" : undefined))}${after ? ", [after]" : ""})`
      : `conn.execute(${T.sql}\`${text(after ? "${after}" : undefined)}\`)`;
  return [
    "    /** The ids of the next tenants that are not closed, in id order, past `after`. */",
    "    async openTenants(after?: string): Promise<{ id: string }[]> {",
    `      const found: unknown = after === undefined ? await ${run(false)} : await ${run(true)};`,
    `      const page = ${usingMikro ? "found as { id: string }[]" : "(found as { rows: { id: string }[] }).rows"};`,
    "      return page.map((row) => ({ id: String(row.id) }));",
    "    },",
  ];
}

function stateOf(sys: SystemIR, plan: AskedRegistry, usingMikro: boolean): string[] {
  const { closedField } = plan;
  const closed = closedField === undefined ? "false" : closedSql({ ...plan, closedField });
  const text = (org: string): string =>
    `select ${closed} as "closed" from ${registryTableSql(sys)} where "id" = ${org} limit 1`;
  const rows = usingMikro
    ? `(await conn.execute(${JSON.stringify(text("?"))}, [org])) as { closed: boolean }[]`
    : `(await conn.execute(${T.sql}\`${text("${org}")}\`)).rows as unknown as { closed: boolean }[]`;
  return [
    "    /** The tenant's registry row: there, soft-deleted (closed), or not there at all. */",
    `    async stateOf(org: string): Promise<"open" | "closed" | "unknown"> {`,
    `      if (!ORG_ID.test(org)) return "unknown";`,
    `      const [row] = ${rows};`,
    `      if (row === undefined) return "unknown";`,
    `      return row.closed ? "closed" : "open";`,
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
