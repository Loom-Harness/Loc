// The tables a context's own declarations persist to, one entry per table, with
// the declaration each belongs to.  The derivation mirrors `schemaFromModule`
// (src/system/migrations-builder.ts) table for table;
// `test/ir/persisted-table-collision.test.ts` pins the two against each other over
// a corpus, so a reader of this list cannot miss a table the DDL creates.

import { keepsRowsInRuntimeTable } from "../../util/builtin-aggregates.js";
import { workflowStateTableName } from "../../util/naming.js";
import { tableNameFor } from "../../util/storage-names.js";
import type {
  AggregateIR,
  EnrichedBoundedContextIR,
  ProjectionIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection } from "../types/loom-ir.js";
import type { OriginRef } from "../types/origin.js";
import { isTphBase, isTphConcrete, tableOwnerName } from "../util/inheritance.js";
import { valueCollectionsFor } from "../util/value-collections.js";
import { eventLogTable } from "./event-log.js";
import { foldParts } from "./fold-parts.js";
import { partKeys } from "./part-keys.js";

/** The declaration whose rows a table holds. */
export type TableHolder =
  /** Its own rows, or those of a part, a value list or a reference list of it. */
  | { readonly kind: "aggregate"; readonly aggregate: AggregateIR }
  | { readonly kind: "workflow"; readonly workflow: WorkflowIR }
  /** The part of the fold that fills this table (`foldParts`). */
  | { readonly kind: "projection"; readonly projection: ProjectionIR }
  | { readonly kind: "event-log" };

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
  readonly holder: TableHolder;
  /** The tables whose rows these belong to, on a part's, a join and a value list's
   *  table, in the order of the row's keys to them. */
  readonly parentTables?: readonly string[];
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
    if (agg.persistedAs === "eventLog") {
      hasEventStream = true;
      continue;
    }
    // A concrete of a shared table has none of its own; its child tables hang off
    // the shared one.
    const root = tableNameFor(tableOwnerName(agg, pool));
    const of = { holder: { kind: "aggregate", aggregate: agg } as const, origin: agg.origin };
    if (!isTphConcrete(agg, pool))
      out.push({
        ...of,
        table: root,
        owner: `aggregate '${agg.name}'`,
        declaredName: agg.name,
        kind: "aggregate",
      });
    if (isTphBase(agg, pool)) continue;
    if ((agg.savingShape ?? "relational") !== "relational") continue;
    for (const part of agg.parts) {
      out.push({
        ...of,
        table: tableNameFor(part.name),
        owner: `entity '${part.name}' of aggregate '${agg.name}'`,
        declaredName: part.name,
        kind: "part",
        parentTables: partKeys(agg, part.name, tableOwnerName(agg, pool)).owners.map((o) =>
          tableNameFor(o.references),
        ),
      });
    }
    for (const assoc of agg.associations) {
      out.push({
        ...of,
        table: assoc.joinTable,
        owner: `the join table of '${agg.name}.${assoc.fieldName}'`,
        declaredName: `${agg.name}.${assoc.fieldName}`,
        kind: "join",
        parentTables: [root],
      });
    }
    for (const owner of [agg, ...agg.parts]) {
      for (const vc of valueCollectionsFor(owner)) {
        out.push({
          ...of,
          table: vc.childTable,
          owner: `the value-collection table of '${owner.name}.${vc.fieldName}'`,
          declaredName: `${owner.name}.${vc.fieldName}`,
          kind: "value-collection",
          parentTables: [owner === agg ? root : tableNameFor(owner.name)],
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
      holder: { kind: "workflow", workflow: wf },
      origin: wf.origin,
    });
  }
  for (const proj of ctx.projections.filter(isMaterializedProjection)) {
    const { own, shared } = foldParts(proj);
    const row = { declaredName: proj.name, kind: "projection" as const, origin: proj.origin };
    out.push({
      ...row,
      table: tableNameFor(proj.name),
      owner: `projection '${proj.name}'`,
      holder: { kind: "projection", projection: own },
    });
    if (shared)
      out.push({
        ...row,
        table: tableNameFor(shared.name),
        owner: `the shared events of projection '${proj.name}'`,
        holder: { kind: "projection", projection: shared },
      });
  }
  if (hasEventStream) {
    out.push({
      table: eventLogTable(ctx.name),
      owner: `the event log of context '${ctx.name}'`,
      declaredName: ctx.name,
      kind: "event-log",
      holder: { kind: "event-log" },
    });
  }
  return out;
}
