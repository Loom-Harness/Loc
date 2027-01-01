// Whether the database itself keeps a context's rows to their tenant
// (docs/tenancy.md, "Row-level security").
//
//   resource billingState { for: Billing, kind: state, use: primary, rowSecurity: on }
//
// The grain is the context: its aggregates, parts, workflow instances, folds and
// event log are one migration chain.  The filters in the queries are the guarantee
// either way; the policies are a second layer under them.

import type {
  DataSourceIR,
  DeclaredSystemIR,
  EnrichedBoundedContextIR,
  SystemIR,
} from "../types/loom-ir.js";
import { contextTenantTables } from "./tenant-tables.js";

/** The `kind: state` binding of context `name`, which carries the switch. */
const stateBinding = (
  name: string,
  sys: Pick<DeclaredSystemIR, "dataSources">,
): DataSourceIR | undefined =>
  sys.dataSources.find((d) => d.contextName === name && d.kind === "state");

/** What the model says for context `name`; undefined when it says nothing. */
export function contextRowSecurity(
  name: string,
  sys: Pick<DeclaredSystemIR, "dataSources">,
): "on" | "off" | undefined {
  return stateBinding(name, sys)?.rowSecurity;
}

/** Whether `ctx` has a table whose rows name a tenant. */
export function holdsTenantRows(
  ctx: EnrichedBoundedContextIR,
  sys: Pick<SystemIR, "tenancy">,
): boolean {
  return [...contextTenantTables(ctx, sys).values()].some((t) => t.class !== "none");
}
