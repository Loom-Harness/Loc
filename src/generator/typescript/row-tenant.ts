// Events raised on a `tenantOwned` row carry the ROW's tenant (`eventsCarryRowTenant`):
// a save raises them with it (`raisedBy`, `platform/auth/callers.ts`), and in another
// tenant than the caller's they leave the user behind.

import type { AggregateIR } from "../../ir/types/loom-ir.js";
import { tenantFieldName } from "../../ir/util/tenant-field.js";
import { eventsCarryRowTenant } from "../../ir/util/tenant-stance.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { authModule } from "./layout.js";
import { T } from "./ts-symbols.js";

/** The save's partner check (`aggregateCrossOrgEmits`), on the save's
 *  transaction `handle`: an event an operation raised in another tenant passes
 *  only while that tenant holds a partner row naming the sending tenant, else the
 *  save rolls back with 403. */
export function crossOrgSaveCheck(indent: string, handle: string): string {
  const allowed = ref(tsNamed(authModule("middleware"), "crossOrgRaiseAllowed"));
  return `${indent}for (const event of pendingEvents) if (!(await ${allowed}(event, ${handle}))) throw new ${T.ForbiddenError}(\`Forbidden: \${(event as { type: string }).type} crosses to a tenant that is not a partner of the sending tenant\`);`;
}

/** The tenant of `row` its events are raised in, as an expression, or undefined when
 *  they carry the caller's. */
export function rowTenantOf(
  agg: Pick<AggregateIR, "name" | "fields" | "capabilities" | "persistedAs">,
  row = "aggregate",
): string | undefined {
  return eventsCarryRowTenant(agg) ? `${row}.${tenantFieldName(agg)}` : undefined;
}
