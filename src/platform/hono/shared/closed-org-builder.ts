// Which tenants may be entered, on node (`src/ir/plan/closed-org.ts`): the binding of the
// middleware's registry read (`platform/orgs.store.ts`), and the dispatcher
// wrapper that drops the events raised in a closed tenant.
//
// `platform/auth/middleware.ts` asks the read (`orgIsClosed`) wherever a request
// or a `with` block enters a tenant.

import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { authModule, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { orglessEventNames } from "../../../ir/plan/event-org.js";
import type { SystemIR } from "../../../ir/types/loom-ir.js";
import { membershipAggregateOf } from "../../../ir/util/membership-aggregate.js";
import { membershipEraseDueEvent } from "../../../util/principal.js";

/** The statement `createApp` binds the middleware's registry read with.
 *  `database` names the registry's database on a deployable with several: the
 *  asking body's transaction may be on another. */
export function bindTenantStatesLine(database: string | undefined): string {
  const bind = ref(tsNamed(authModule("middleware"), "bindTenantStates"));
  const open = ref(tsNamed(NODE_MODULES.orgStore, "openOrgs"));
  const scope = ref(tsNamed(NODE_MODULES.store, "systemScope"));
  const on =
    database === undefined
      ? "(handle ?? db) as typeof db"
      : `${ref(tsNamed(NODE_MODULES.databases, "readingOn"))}(${JSON.stringify(database)}, handle)`;
  return `  ${bind}((org, handle) => ${open}(${on}, ${scope}("may the tenant be entered")).stateOf(org));`;
}

/** `host/closed-tenants.ts`: the wrapper every delivery path runs behind. */
export function renderClosedOrgDelivery(sys: SystemIR): string {
  const orgless = JSON.stringify([...orglessEventNames(sys)].sort());
  const dispatcher = TT.DomainEventDispatcher;
  // An erasure owed to a closed org is kept, not dropped: its listener's tenant
  // block refuses it, so it parks until the org is reopened or purged.
  const member = membershipAggregateOf(sys);
  const erasure = member && membershipEraseDueEvent(member.aggregate.name);
  const kept = erasure === undefined ? "" : ` || type === ${JSON.stringify(erasure)}`;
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
    `      const org = ORGLESS_EVENTS.has(type)${kept} ? null : (${T.currentEventOrigin}()?.tenant ?? null);`,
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
