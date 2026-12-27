// -------------------------------------------------------------------------
// Persisted-table name collisions (`loom.persisted-table-collision`).
//
// Every persisted declaration in a context owns a physical table whose name is
// DERIVED from its declared name: an aggregate `Sweep` → `sweeps`, a workflow
// `sweep` → `sweeps`, a part `Line` → `lines`, a materialized projection, a
// `X id[]` join table, a `<VO>[]` child table, the `<ctx>_events` log.  Two of
// them deriving the same name is a valid-looking model that every backend turns
// into broken output — the migration CREATEs the table twice, the Drizzle
// schema exports the same const twice, the ORMs bind two models to one
// relation.  The namespace checks compare DECLARED names (case-sensitively),
// so `workflow sweep` beside `aggregate Sweep` passes them; this check compares
// the derived TABLE names instead.
//
// The derivation mirrors `schemaFromModule` (src/system/migrations-builder.ts)
// table for table; `test/ir/persisted-table-collision.test.ts` pins the two
// against each other over a corpus, so the check cannot drift from the DDL it
// guards.  Scope is one context: every table a context owns lands in that
// context's schema, while sibling contexts get their own schema by default.
//
// Two contexts of one deployable may share a table name only where the adapter
// names the schema.  MikroORM and Dapper name the bare table and reach the
// schema through `search_path`, so a second `things` would read and write the
// first context's rows, whatever tenant they belong to
// (`validateHostedTableCollisions`).
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { keepsRowsInRuntimeTable } from "../../../util/builtin-aggregates.js";
import { workflowStateTableName } from "../../../util/naming.js";
import { tableNameFor } from "../../../util/storage-names.js";
import { foldParts } from "../../plan/fold-parts.js";
import { eventLogTable } from "../../plan/index.js";
import type { EnrichedBoundedContextIR, EnrichedLoomModel } from "../../types/loom-ir.js";
import { isMaterializedProjection } from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import { contextDatabase } from "../../util/databases.js";
import { isTphBase, isTphConcrete } from "../../util/inheritance.js";
import { valueCollectionsFor } from "../../util/value-collections.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { UNQUALIFIED_SQL_ADAPTERS } from "./migration-checks.js";

export interface PersistedTable {
  /** The physical table name the migration DDL creates. */
  readonly table: string;
  /** Human-readable owner, e.g. `aggregate 'Sweep'`. */
  readonly owner: string;
  /** The declared name the table derives from (`Sweep`). */
  readonly declaredName: string;
  readonly kind:
    | "aggregate"
    | "part"
    | "join"
    | "value-collection"
    | "workflow"
    | "projection"
    | "event-log";
  /** Source span of the declaration, when lowering captured one. */
  readonly origin?: OriginRef;
}

/** Every table a context's own declarations persist to, in declaration order.
 *  Saving-shape bindings declared on a `resource` can only REMOVE part / join
 *  tables (document / embedded fold them into the root row); the aggregate's
 *  own `savingShape` is honoured here, so a binding-only override can at most
 *  make this list a superset of the DDL. */
export function persistedTablesOf(ctx: EnrichedBoundedContextIR): PersistedTable[] {
  const out: PersistedTable[] = [];
  const pool = ctx.aggregates;
  let hasEventStream = false;
  for (const agg of pool) {
    if (agg.isAbstract && !isTphBase(agg, pool)) continue;
    if (keepsRowsInRuntimeTable(agg)) continue;
    if (isTphConcrete(agg, pool)) {
      for (const part of agg.parts) {
        out.push({
          table: tableNameFor(part.name),
          owner: `entity '${part.name}' of aggregate '${agg.name}'`,
          declaredName: part.name,
          kind: "part",
          origin: agg.origin,
        });
      }
      continue;
    }
    if (agg.persistedAs === "eventLog") {
      hasEventStream = true;
      continue;
    }
    out.push({
      table: tableNameFor(agg.name),
      owner: `aggregate '${agg.name}'`,
      declaredName: agg.name,
      kind: "aggregate",
      origin: agg.origin,
    });
    if (isTphBase(agg, pool)) continue;
    const shape = agg.savingShape ?? "relational";
    if (shape !== "relational") continue;
    for (const part of agg.parts) {
      out.push({
        table: tableNameFor(part.name),
        owner: `entity '${part.name}' of aggregate '${agg.name}'`,
        declaredName: part.name,
        kind: "part",
        origin: agg.origin,
      });
    }
    for (const assoc of agg.associations) {
      out.push({
        table: assoc.joinTable,
        owner: `the join table of '${agg.name}.${assoc.fieldName}'`,
        declaredName: `${agg.name}.${assoc.fieldName}`,
        kind: "join",
        origin: agg.origin,
      });
    }
    for (const owner of [agg, ...agg.parts]) {
      for (const vc of valueCollectionsFor(owner)) {
        out.push({
          table: vc.childTable,
          owner: `the value-collection table of '${owner.name}.${vc.fieldName}'`,
          declaredName: `${owner.name}.${vc.fieldName}`,
          kind: "value-collection",
          origin: agg.origin,
        });
      }
    }
  }
  for (const wf of ctx.workflows) {
    if (wf.eventSourced) {
      hasEventStream = true;
      continue;
    }
    if (!wf.correlationField) continue;
    out.push({
      table: workflowStateTableName(wf.name),
      owner: `workflow '${wf.name}'`,
      declaredName: wf.name,
      kind: "workflow",
      origin: wf.origin,
    });
  }
  for (const proj of ctx.projections.filter(isMaterializedProjection)) {
    const { shared } = foldParts(proj);
    const row = { declaredName: proj.name, kind: "projection" as const, origin: proj.origin };
    out.push({ ...row, table: tableNameFor(proj.name), owner: `projection '${proj.name}'` });
    if (shared)
      out.push({
        ...row,
        table: tableNameFor(shared.name),
        owner: `the shared events of projection '${proj.name}'`,
      });
  }
  if (hasEventStream) {
    out.push({
      table: eventLogTable(ctx.name),
      owner: `the event log of context '${ctx.name}'`,
      declaredName: ctx.name,
      kind: "event-log",
    });
  }
  return out;
}

export function validatePersistedTableCollisions(
  ctx: EnrichedBoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  const byTable = new Map<string, PersistedTable>();
  for (const t of persistedTablesOf(ctx)) {
    const first = byTable.get(t.table);
    if (!first) {
      byTable.set(t.table, t);
      continue;
    }
    // A workflow and an aggregate with the IDENTICAL name are already refused
    // by `loom.workflow-name-collision`; repeating it as a table clash would
    // only double the report.  Every other identical-name pair (an aggregate
    // and a projection, two same-named parts) has no namespace gate, so it is
    // reported here.
    const kinds = new Set([first.kind, t.kind]);
    if (first.declaredName === t.declaredName && kinds.has("workflow") && kinds.has("aggregate")) {
      continue;
    }
    diags.push({
      severity: "error",
      code: "loom.persisted-table-collision",
      message: diagMessage("loom.persisted-table-collision", {
        ctx: ctx.name,
        first: first.owner,
        second: t.owner,
        table: t.table,
      }),
      source: `${ctx.name}/${t.declaredName}`,
      origin: t.origin,
    });
  }
}

/** Two contexts one deployable hosts must not own the same table name on an
 *  adapter that names tables without their schema.  Dapper connects each
 *  context to its own database, so there the two must also share one; every
 *  MikroORM connection maps every hosted entity, and refuses the duplicate. */
export function validateHostedTableCollisions(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const sys of loom.systems) {
    const contexts = sys.subdomains.flatMap((s) => s.contexts);
    for (const dep of sys.deployables) {
      if (!dep.persistence || !UNQUALIFIED_SQL_ADAPTERS.has(dep.persistence)) continue;
      const byTable = new Map<string, { ctx: string; owned: PersistedTable }>();
      for (const ctx of contexts.filter((c) => dep.contextNames.includes(c.name))) {
        for (const owned of persistedTablesOf(ctx)) {
          const key =
            dep.persistence === "dapper"
              ? `${contextDatabase(sys, dep, ctx.name)?.name} ${owned.table}`
              : owned.table;
          const first = byTable.get(key);
          if (!first) byTable.set(key, { ctx: ctx.name, owned });
          if (!first || first.ctx === ctx.name) continue;
          const source = `${ctx.name}/${owned.declaredName}`;
          if (ctx.aggregates.some((a) => a.builtin && a.name === owned.declaredName)) {
            diags.push({
              severity: "error",
              code: "loom.audit-store-persistence-unsupported",
              message: diagMessage("loom.audit-store-persistence-unsupported", {
                deployable: dep.name,
                persistence: dep.persistence,
                name: owned.declaredName,
                first: first.ctx,
                second: ctx.name,
                table: owned.table,
              }),
              source,
            });
            continue;
          }
          diags.push({
            severity: "error",
            code: "loom.persisted-table-collision",
            message: diagMessage("loom.persisted-table-collision#hosted", {
              deployable: dep.name,
              persistence: dep.persistence,
              first: `${first.owned.owner} of context '${first.ctx}'`,
              second: `${owned.owner} of context '${ctx.name}'`,
              table: owned.table,
            }),
            source,
            origin: owned.origin,
          });
        }
      }
    }
  }
}

// -------------------------------------------------------------------------
// The reserved table namespace (`loom.persisted-table-reserved`).
//
// Tables the generated runtime owns — the outbox, the consumer inbox, the timer
// tables, the migration and seed ledgers — live beside the user's tables in the
// same schema and are named with a leading `_` (D-NO-TOOL-NAME).  A user
// declaration whose derived table starts with `_` could take one of those
// names, and the migration would then create one table for two owners.  The DSL
// can reach that namespace two ways: an identifier may start with `_` (the `ID`
// terminal admits it, and `snake` keeps it), and a relational binding's
// `tablePrefix:` is prepended to every table of its context.  Both are refused
// here so the namespace stays the runtime's.
// -------------------------------------------------------------------------

/** The leading character every runtime-owned table name carries. */
const RESERVED_TABLE_PREFIX = "_";

export function validateReservedTableNames(
  ctx: EnrichedBoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  for (const t of persistedTablesOf(ctx)) {
    if (!t.table.startsWith(RESERVED_TABLE_PREFIX)) continue;
    diags.push({
      severity: "error",
      code: "loom.persisted-table-reserved",
      message: diagMessage("loom.persisted-table-reserved#declaration", {
        ctx: ctx.name,
        owner: t.owner,
        table: t.table,
      }),
      source: `${ctx.name}/${t.declaredName}`,
      origin: t.origin,
    });
  }
}

export function validateReservedTablePrefixes(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const sys of loom.systems) {
    for (const d of sys.dataSources) {
      if (d.tablePrefix === undefined || !d.tablePrefix.startsWith(RESERVED_TABLE_PREFIX)) continue;
      diags.push({
        severity: "error",
        code: "loom.persisted-table-reserved",
        message: diagMessage("loom.persisted-table-reserved#prefix", {
          resource: d.name,
          prefix: d.tablePrefix,
        }),
        source: `${sys.name}/${d.name}`,
      });
    }
  }
}
