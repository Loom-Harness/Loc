// Whose rows a table holds, for every table of a deployable (docs/tenancy.md).
//
//   tenant   every row belongs to a tenant: `tenant_id` is NOT NULL.
//   mixed    a row belongs to a tenant, or to none: `tenant_id` is nullable.
//   none     no row belongs to a tenant: shared data, the registry itself, and
//            the runtime's own bookkeeping.
//
// One answer, from the MODEL and never from a column's name: shared data may
// declare a field that is stored in a `tenant_id` column.  The migrations, the
// tenant purge and the row policies read it here;
// `test/system/tenant-tables-census.test.ts` holds that every table a model gives
// a live deployable is in exactly one class, and that its `tenant_id` column agrees
// with it.
//
// A child table (a part's, a join, a value list's) takes the class of the aggregate
// it belongs to and names its parent table.

import { AUDIT_RECORDS_TABLE } from "../../util/audit-records-table.js";
import { PROVENANCE_TABLE } from "../../util/provenance-table.js";
import { foldTenancyFor } from "../enrich/fold-tenancy.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedBoundedContextIR,
  FieldIR,
  SystemIR,
} from "../types/loom-ir.js";
import { isTphBase, isTphConcrete, rootBaseOf, tphConcretesOf } from "../util/inheritance.js";
import { tenantField } from "../util/tenant-field.js";
import { isTenantData } from "../util/tenant-stance.js";
import { persistedTablesOf, type TableHolder } from "./context-tables.js";
import { keepsHistory } from "./history-tables.js";
import { workflowInstanceRowScope } from "./route-scope.js";
import type { SystemTableRole, SystemTables } from "./system-tables.js";

export type TenantClass = "tenant" | "mixed" | "none";

export interface TableTenancy {
  readonly class: TenantClass;
  /** The tables whose rows this one's belong to, on a child table: its first keys lead
   *  to them, in this order. */
  readonly parentTables?: readonly string[];
}

type Tenancy = Pick<SystemIR, "tenancy">;

/** The class of a table several kinds of row share. */
function together(classes: readonly TenantClass[]): TenantClass {
  const [first, ...rest] = classes;
  if (first === undefined) return "none";
  return rest.every((c) => c === first) ? first : "mixed";
}

/** The class of the rows of `agg`, a shared table's base included. */
function aggregateTenantClass(
  agg: AggregateIR,
  pool: readonly AggregateIR[],
  _sys: Tenancy,
): TenantClass {
  const stored = isTphBase(agg, pool) ? tphConcretesOf(agg, pool) : [];
  return together(
    (stored.length > 0 ? stored : [agg]).map((a) => {
      if (!isTenantData(a)) return "none";
      // The built-in records of what happened also cover shared data.
      return tenantField(a)?.type.kind === "optional" ? "mixed" : "tenant";
    }),
  );
}

/** Whether every row of the shared table of `base` holds the subtype field `f`: the
 *  tenant field, where each subtype is tenant data.  Any other field a subtype adds is
 *  empty on the rows of its siblings, so its column admits none. */
export function sharedTableRequires(
  base: AggregateIR,
  pool: readonly AggregateIR[],
  f: Pick<FieldIR, "name">,
): boolean {
  return (
    aggregateTenantClass(base, pool, { tenancy: undefined }) === "tenant" &&
    tphConcretesOf(base, pool).every((c) => tenantField(c)?.name === f.name)
  );
}

/** Whether the column behind the field `name` of `agg` admits NULL for its siblings'
 *  sake alone: `agg` is a subtype in a shared table, and the field is its own. */
export function sharedColumnMayBeEmpty(
  agg: AggregateIR,
  pool: readonly AggregateIR[],
  name: string,
): boolean {
  if (!isTphConcrete(agg, pool)) return false;
  const base = rootBaseOf(agg, pool);
  return (
    agg.fields.some((f) => f.name === name) &&
    !base.fields.some((f) => f.name === name) &&
    !sharedTableRequires(base, pool, { name })
  );
}

/** The field of `agg` whose value its row and every row below it carry as
 *  `tenant_id`: its parts', joins' and value lists', whose tables are of the class
 *  `tenant`.  Undefined where they belong to no tenant. */
export function rowTenantField(agg: AggregateIR): FieldIR | undefined {
  return aggregateTenantClass(agg, [agg], { tenancy: undefined }) === "tenant"
    ? tenantField(agg)
    : undefined;
}

/** The class of `ctx`'s event log, which every stream of the context shares. */
export function eventLogTenantClass(
  ctx: Pick<BoundedContextIR, "aggregates" | "workflows">,
  sys: Tenancy,
): TenantClass {
  return together([
    ...ctx.aggregates
      .filter((a) => a.persistedAs === "eventLog")
      .map((a) => aggregateTenantClass(a, ctx.aggregates, sys)),
    ...ctx.workflows
      .filter((w) => w.eventSourced)
      .map((w): TenantClass => (workflowInstanceRowScope(w) ? "mixed" : "none")),
  ]);
}

function classOf(holder: TableHolder, ctx: EnrichedBoundedContextIR, sys: Tenancy): TenantClass {
  switch (holder.kind) {
    case "aggregate":
      return aggregateTenantClass(holder.aggregate, ctx.aggregates, sys);
    // An instance no tenant started, by a shared event or a timer, has none.
    case "workflow":
      return workflowInstanceRowScope(holder.workflow) ? "mixed" : "none";
    // What shared events fill is a table of its own (`foldParts`).
    case "projection":
      return foldTenancyFor(holder.projection) ? "tenant" : "none";
    case "event-log":
      return eventLogTenantClass(ctx, sys);
  }
}

/** The tenancy of every table of `ctx`'s chain, by table name. */
export function contextTenantTables(
  ctx: EnrichedBoundedContextIR,
  sys: Tenancy,
): ReadonlyMap<string, TableTenancy> {
  const out = new Map<string, TableTenancy>();
  // A lineage or change record is about any row of the context.
  const history: TenantClass = sys.tenancy ? "mixed" : "none";
  if (keepsHistory(ctx, "audit")) out.set(AUDIT_RECORDS_TABLE, { class: history });
  if (keepsHistory(ctx, "provenance")) out.set(PROVENANCE_TABLE, { class: history });
  for (const t of persistedTablesOf(ctx)) {
    out.set(t.table, {
      class: classOf(t.holder, ctx, sys),
      ...(t.parentTables === undefined ? {} : { parentTables: t.parentTables }),
    });
  }
  return out;
}

/** The system tables whose rows name the tenant they were written for.  The rest
 *  are bookkeeping no tenant owns: an inbox claim, a counter and a stored send
 *  result are found by their key alone. */
const TENANT_NAMING: Readonly<Record<SystemTableRole, boolean>> = {
  outbox: true,
  upload: true,
  idempotencyKey: true,
  inbox: false,
  sendResult: false,
  rateLimit: false,
  timer: false,
  timerRuns: false,
  migrations: false,
  seed: false,
};

/** The class of the system table named `table` in the schema of `tables`. */
export function systemTableClass(table: string, tables: SystemTables, sys: Tenancy): TenantClass {
  const role = SYSTEM_TABLE_ROLES.find((r) => tables.name[r] === table);
  if (!role) throw new Error(`internal: no system table is named '${table}'`);
  return systemTenantClass(role, sys);
}

const SYSTEM_TABLE_ROLES = Object.keys(TENANT_NAMING) as SystemTableRole[];

/** The class of a deployable's system table. */
export function systemTenantClass(role: SystemTableRole, sys: Tenancy): TenantClass {
  return sys.tenancy && TENANT_NAMING[role] ? "mixed" : "none";
}
