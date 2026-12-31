// Which tenants may be entered, on node (`src/ir/plan/closed-org.ts`): the binding of the
// middleware's registry read (`platform/orgs.store.ts`), and the dispatcher
// wrapper that drops the events raised in a closed tenant.
//
// `platform/auth/middleware.ts` asks the read (`orgIsClosed`) wherever a request
// or a `with` block enters a tenant.

import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, refType, tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { readingBeside } from "../../../generator/typescript/emit/database-handle.js";
import { authModule, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { orglessEventNames } from "../../../ir/plan/event-org.js";
import type { EventIR, SystemIR } from "../../../ir/types/loom-ir.js";

/** The statement `createApp` binds the middleware's registry read with.
 *  `database` names the registry's database on a deployable with several: the
 *  asking body's transaction may be on another. */
export function bindTenantStatesLine(database: string | undefined): string {
  const bind = ref(tsNamed(authModule("middleware"), "bindTenantStates"));
  const open = ref(tsNamed(NODE_MODULES.orgStore, "openOrgs"));
  const scope = ref(tsNamed(NODE_MODULES.store, "systemScope"));
  return `  ${bind}((org, handle) => ${open}(${readingBeside(database)}, ${scope}("may the tenant be entered")).stateOf(org));`;
}

/** `host/closed-tenants.ts`: the wrapper every delivery path runs behind.
 *  `events`: the events the deployable dispatches.  `database` names the
 *  registry's on a deployable with several: the read runs in the relay's
 *  transaction where that is on it, and never asks its pool for a second
 *  connection meanwhile. */
export function renderClosedOrgDelivery(
  sys: SystemIR,
  events: readonly EventIR[],
  database: string | undefined,
): string {
  const registry = database === undefined ? "relay" : `relay.on(${JSON.stringify(database)})`;
  const orgless = JSON.stringify([...orglessEventNames(sys, events)].sort());
  const dispatcher = TT.DomainEventDispatcher;
  const closed = ref(tsNamed(authModule("middleware"), "orgIsClosed"));
  return [
    `/** The events that carry no tenant, whichever org raised them. */`,
    `const ORGLESS_EVENTS: ReadonlySet<string> = new ${jsGlobal("Set")}(${orgless});`,
    ``,
    `/** \`inner\`, minus the events raised in a closed org: one is logged, counted`,
    ` *  and dropped, so a relayed row counts as delivered and is not retried.`,
    ` *  \`relay\` stands in the transaction the delivery runs in, when there is one. */`,
    `export function dropClosedOrgs(inner: ${dispatcher}, relay?: ${refType(tsNamed(NODE_MODULES.work, "Work"))}<unknown>): ${dispatcher} {`,
    `  return {`,
    `    ...inner,`,
    `    async dispatch(event, origin) {`,
    `      // Read off the plain shape: a model may declare no event at all.`,
    `      const { type } = event as { readonly type: string };`,
    `      const org = ORGLESS_EVENTS.has(type) ? null : ((origin as ${TT.EventOrigin} | null)?.tenant ?? null);`,
    `      if (await (relay === undefined ? ${closed}(org) : ${registry}.run((db) => ${closed}(org, db)))) {`,
    `        ${renderHonoStoreLogCall("deliveryDropped", 'event_type: type, tenant_context: org, reason: "org_closed"', T.requestLog)}`,
    `        ${T.recordDroppedDelivery}("org_closed");`,
    `        return;`,
    `      }`,
    `      await inner.dispatch(event, origin);`,
    `    },`,
    `  };`,
    `}`,
    ``,
  ].join("\n");
}
