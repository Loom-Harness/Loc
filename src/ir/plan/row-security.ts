// Whether the database itself keeps a context's rows to their tenant
// (docs/tenancy.md, "Row-level security").
//
//   resource billingState { for: Billing, kind: state, use: primary, rowSecurity: on }
//
// The grain is the context: its aggregates, parts, workflow instances, folds and
// event log are one migration chain.  The filters in the queries are the guarantee
// either way; the policies are a second layer under them.

import { TENANT_COLUMN } from "../../util/tenant-names.js";
import type {
  DataSourceIR,
  DeclaredSystemIR,
  EnrichedBoundedContextIR,
  SystemIR,
} from "../types/loom-ir.js";
import type { ColumnType } from "../types/migrations-ir.js";
import type { ChainHistory } from "./migration-chains.js";
import { finalTables, type TableName } from "./ops-jobs.js";
import type { SystemTables } from "./system-tables.js";
import { contextTenantTables, systemTableClass } from "./tenant-tables.js";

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

/** The setting of a transaction that names the tenant whose rows it may touch. */
export const TENANT_SETTING = "loom.tenant";

/** A table under policies: its class, and the type its tenant column has. */
export interface SecuredTable extends TableName {
  readonly class: "tenant" | "mixed";
  readonly tenantType: ColumnType;
  /** The app may add a row for any tenant, and reads back only its own: the outbox,
   *  where an event for another tenant is written by whoever raises it. */
  readonly anyTenantWrites?: true;
}

export interface RowSecurityPlan {
  readonly secured: readonly SecuredTable[];
  /** The tables an earlier model may have left policies on, with the switch off now, or
   *  with rows that belong to no tenant any more. */
  readonly open: readonly TableName[];
}

/** The tables of a deployable that go under row-level security, as its migration chains
 *  leave them; undefined when none of its contexts says anything about it.
 *
 *  The system tables are the deployable's, and hold rows of each of its contexts, so one
 *  context that has it on puts them under it. */
export function rowSecurityPlan(
  sys: Pick<SystemIR, "tenancy" | "dataSources">,
  contexts: readonly EnrichedBoundedContextIR[],
  histories: readonly ChainHistory[],
  systemTables: SystemTables,
): RowSecurityPlan | undefined {
  const says = new Map(contexts.map((c) => [c.name, contextRowSecurity(c.name, sys)] as const));
  const any = [...says.values()];
  const ofDeployable = any.includes("on") ? "on" : any.includes("off") ? "off" : undefined;
  if (ofDeployable === undefined) return undefined;
  const classes = new Map(contexts.map((c) => [c.name, contextTenantTables(c, sys)] as const));
  const secured: SecuredTable[] = [];
  const open: TableName[] = [];
  for (const { table, chain } of finalTables(histories)) {
    const system = chain.kind === "deployable";
    const said = system ? ofDeployable : says.get(chain.name);
    if (said === undefined) continue;
    const tenancy = system
      ? systemTableClass(table.name, systemTables, sys)
      : classes.get(chain.name)?.get(table.name)?.class;
    const column = table.columns.find((c) => c.name === TENANT_COLUMN);
    const { schema, name } = table;
    if (said === "off" || tenancy === undefined || tenancy === "none") open.push({ schema, name });
    else {
      if (!column) throw new Error(`internal: '${name}' holds tenant rows and no ${TENANT_COLUMN}`);
      secured.push({
        schema,
        name,
        class: tenancy,
        tenantType: column.type,
        ...(system && name === systemTables.name.outbox ? { anyTenantWrites: true as const } : {}),
      });
    }
  }
  return { secured, open };
}

/** Whether a deployable that hosts `contextNames` sets the tenant on its transactions. */
export const deployableSecuresRows = (
  contextNames: readonly string[],
  sys: Pick<DeclaredSystemIR, "dataSources">,
): boolean => contextNames.some((name) => contextRowSecurity(name, sys) === "on");
