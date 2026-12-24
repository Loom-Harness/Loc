// A closed tenant on node (`src/ir/plan/closed-tenant.ts`): the store that answers
// whether a tenant's registry row is soft-deleted, and the dispatcher wrapper that
// drops the events raised in a closed tenant.
//
// The store is the only reader of that fact.  The registry's own read scope
// hides a soft-deleted row, so the statement names the table directly, as the
// membership read of the tenant switch does.  `platform/auth/middleware.ts` asks it
// (`orgIsClosed`) wherever a request or a `with` block enters a tenant.

import { UUID_PATTERN } from "../../../generator/_auth/claim-decode.js";
import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { registryTableSql } from "../../../generator/_persistence/registry-table.js";
import { authModule, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { ClosableRegistry } from "../../../ir/plan/closed-org.js";
import { orglessEventNames } from "../../../ir/plan/event-org.js";
import type { SystemIR } from "../../../ir/types/loom-ir.js";
import { snake } from "../../../util/naming.js";

/** `platform/tenants.store.ts`. */
export function renderClosedOrgStore(
  sys: SystemIR,
  plan: ClosableRegistry,
  persistence: "drizzle" | "mikroorm",
): string {
  const storeType = (name: string): string => refType(tsNamed(NODE_MODULES.store, name));
  const closed =
    plan.aggregate.savingShape === "document"
      ? `("data"->>'${plan.closedField}')::boolean`
      : `"${snake(plan.closedField)}"`;
  const text = (org: string): string =>
    `select 1 from ${registryTableSql(sys)} where "id" = ${org} and ${closed} limit 1`;
  const mikro = persistence === "mikroorm";
  const rows = mikro
    ? `(await conn.getConnection().execute(${JSON.stringify(text("?"))}, [org], "all", conn.getTransactionContext())) as unknown[]`
    : `(await conn.execute(${T.sql}\`${text("${org}")}\`)).rows as unknown[]`;
  return [
    `// Which orgs are closed: the registry rows that are soft-deleted.  An org with`,
    `// no registry row is not closed.`,
    ``,
    `const ORG_ID = /${UUID_PATTERN}/i;`,
    ``,
    `export function openOrgs(db: ${storeType("Db")}, _within: ${storeType("SystemScope")}) {`,
    `  const conn = ${ref(tsNamed(NODE_MODULES.store, "sqlOf"))}<${mikro ? TT.EntityManager : TT.NodePgDatabase}>(db);`,
    `  return {`,
    `    async isClosed(org: string): Promise<boolean> {`,
    `      if (!ORG_ID.test(org)) return false;`,
    `      const found = ${rows};`,
    `      return found.length > 0;`,
    `    },`,
    `  };`,
    `}`,
    ``,
  ].join("\n");
}

/** The statement `createApp` binds the middleware's closed-tenant read with.
 *  `database` names the registry's database on a deployable with several: the
 *  asking body's transaction may be on another. */
export function bindClosedOrgsLine(database: string | undefined): string {
  const bind = ref(tsNamed(authModule("middleware"), "bindClosedOrgs"));
  const open = ref(tsNamed(NODE_MODULES.orgStore, "openOrgs"));
  const scope = ref(tsNamed(NODE_MODULES.store, "systemScope"));
  const on =
    database === undefined
      ? "(handle ?? db) as typeof db"
      : `${ref(tsNamed(NODE_MODULES.databases, "readingOn"))}(${JSON.stringify(database)}, handle)`;
  return `  ${bind}((org, handle) => ${open}(${on}, ${scope}("is the tenant closed")).isClosed(org));`;
}

/** `host/closed-tenants.ts`: the wrapper every delivery path runs behind. */
export function renderClosedOrgDelivery(sys: SystemIR): string {
  const orgless = JSON.stringify([...orglessEventNames(sys)].sort());
  const dispatcher = TT.DomainEventDispatcher;
  return [
    `/** The events that carry no tenant, whichever org raised them. */`,
    `const ORGLESS_EVENTS: ReadonlySet<string> = new ${jsGlobal("Set")}(${orgless});`,
    ``,
    `/** \`inner\`, minus the events raised in a closed org: one is logged, counted`,
    ` *  and dropped, so a relayed row counts as delivered and is not retried.`,
    ` *  \`handle\` is the transaction the delivery runs in, when there is one. */`,
    `export function dropClosedOrgs(inner: ${dispatcher}, handle?: unknown): ${dispatcher} {`,
    `  return {`,
    `    ...inner,`,
    `    async dispatch(event) {`,
    `      // Read off the plain shape: a model may declare no event at all.`,
    `      const { type } = event as { readonly type: string };`,
    `      const org = ORGLESS_EVENTS.has(type) ? null : (${T.currentEventOrigin}()?.tenant ?? null);`,
    `      if (await ${ref(tsNamed(authModule("middleware"), "orgIsClosed"))}(org, handle)) {`,
    `        ${renderHonoStoreLogCall("deliveryDropped", 'event_type: type, tenant_context: org, reason: "org_closed"', T.requestLog)}`,
    `        ${T.recordDroppedDelivery}("org_closed");`,
    `        return;`,
    `      }`,
    `      await inner.dispatch(event);`,
    `    },`,
    `  };`,
    `}`,
    ``,
  ].join("\n");
}
