// Events raised on a `tenantOwned` row carry the ROW's tenant
// (`eventsCarryRowTenant`): a state save records its outbox rows and dispatches
// its events inside `runInRowTenant(aggregate.tenantId, …)`, which keeps the
// request's frame when the tenants agree and otherwise opens the row tenant's
// event-origin frame.

import type { AggregateIR } from "../../ir/types/loom-ir.js";
import { eventsCarryRowTenant } from "../../ir/util/tenant-stance.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { authModule } from "./layout.js";
import { T } from "./ts-symbols.js";

/** `call` (an awaitable expression), run in `agg`'s row-tenant frame when its
 *  events must carry the row's tenant; `call` unchanged otherwise.  `row` names
 *  the row in the emitted method: a save's `aggregate`, a delete's `persisted`,
 *  which is null when there was no row (and then has no events). */
export function inRowTenant(
  agg: Pick<AggregateIR, "capabilities" | "persistedAs">,
  call: string,
  row: "aggregate" | "persisted" | "persisted?" = "aggregate",
): string {
  return eventsCarryRowTenant(agg)
    ? `${T.runInRowTenant}(${row}.tenantId, async () => ${call})`
    : call;
}

/** The dispatch of one saved `event`: in its row-tenant frame, and, when an
 *  operation of the aggregate raises events in another tenant
 *  (`aggregateCrossOrgEmits`), in the tenant `event` was raised in. */
export function dispatchSavedEvent(
  agg: Pick<AggregateIR, "capabilities" | "persistedAs">,
  crossOrg: boolean,
): string {
  if (!crossOrg) return inRowTenant(agg, "this.events.dispatch(event)");
  // The raised tenant's frame opens inside the row tenant's, so it wins.
  const raised = ref(tsNamed(authModule("middleware"), "runAsRaised"));
  return inRowTenant(agg, `${raised}(event, () => this.events.dispatch(event))`);
}

/** The save's partner check (`aggregateCrossOrgEmits`), on the save's
 *  transaction `handle`: an event an operation raised in another tenant passes
 *  only while that tenant holds a partner row naming the sending tenant, else the
 *  save rolls back with 403. */
export function crossOrgSaveCheck(indent: string, handle: string): string {
  const allowed = ref(tsNamed(authModule("middleware"), "crossOrgRaiseAllowed"));
  return `${indent}for (const event of pendingEvents) if (!(await ${allowed}(event, ${handle}))) throw new ${T.ForbiddenError}(\`Forbidden: \${(event as { type: string }).type} crosses to a tenant that is not a partner of the sending org\`);`;
}
