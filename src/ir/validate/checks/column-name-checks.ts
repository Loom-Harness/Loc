// -------------------------------------------------------------------------
// Column name collisions (`loom.column-name-collision`).
//
// A field's column is derived from its name and type (`column-name.ts`): a
// reference `customer: Customer id` is `customer_id`, and so is `customerId`,
// whatever its type.  Beside the fields a table holds columns no field declares:
// the row's `id`, a part's key to the row that contains it, the tenant of a
// workflow run or of a fold's row.  Two members on one column make a migration
// that creates it twice, or one member that reads the other's value, so the pair
// is refused and both are named.
//
// The subtypes of one shared table may declare the same field, which is then one
// column.  A column has one type and one target, so the field must be stored the
// same way in each of them.
//
// The names are asked for as the deployable that hosts the context names them.
// `test/ir/column-name-collision.test.ts` holds the columns listed here against
// the ones the migration builder derives.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { keepsRowsInRuntimeTable } from "../../../util/builtin-aggregates.js";
import { workflowStateTableName } from "../../../util/naming.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { tableNameFor } from "../../../util/storage-names.js";
import { TENANT_COLUMN } from "../../../util/tenant-names.js";
import { foldTenancyFor } from "../../enrich/fold-tenancy.js";
import { countsRowVersion } from "../../enrich/version-check.js";
import { foldTables } from "../../plan/fold-parts.js";
import { contextHosts } from "../../plan/migration-chains.js";
import { CLAUSE_COLUMN, partKeys } from "../../plan/part-keys.js";
import { workflowInstanceRowScope } from "../../plan/route-scope.js";
import {
  elementColumns,
  type ListPlace,
  lineageColumn,
  storedColumns,
} from "../../plan/stored-columns.js";
import { rowTenantField } from "../../plan/tenant-tables.js";
import { hasStateRow } from "../../plan/workflow-sets.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedLoomModel,
  FieldIR,
  TypeIR,
} from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import {
  columnNamingInForce,
  columnNamingOf,
  valueColumn,
  withColumnNaming,
} from "../../util/column-name.js";
import { isTphBase, isTphConcrete, tphConcretesOf } from "../../util/inheritance.js";
import { effectiveSavingShape, resolveDataSourceConfig } from "../../util/resolve-datasource.js";
import { typeLabel } from "../../util/type-label.js";
import { valueCollectionsFor } from "../../util/value-collections.js";
import { aggregateIsVersioned } from "../../util/versioned-capability.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** A column of a table and what puts it there (`'customer'`, `the row's id`). */
interface Column {
  readonly column: string;
  readonly member: string;
}

export interface TableColumns {
  readonly table: string;
  /** The declaration in the message: `aggregate 'Order'`. */
  readonly owner: string;
  readonly declaredName: string;
  readonly columns: readonly Column[];
  readonly origin?: OriginRef;
}

/** Postgres cuts a longer name off (`NAMEDATALEN` - 1).  A column's is ASCII. */
const PG_NAME_LENGTH = 63;

const ROW_ID: Column = { column: "id", member: "the row's own id" };

/** `columns` of the row of `agg`, with the version counter a live backend keeps there.  A member
 *  that takes its column is `validateRowVersionCollisions`'s to refuse. */
const withCounter = (agg: EnrichedAggregateIR, columns: Column[]): Column[] =>
  columnNamingInForce() === "field-name" ||
  !countsRowVersion(agg) ||
  columns.some((c) => c.column === ROW_VERSION_COLUMN)
    ? columns
    : [...columns, { column: ROW_VERSION_COLUMN, member: "the version of the row" }];

/** The columns the tables of `ctx` hold, a table each. */
export function tableColumnsOf(ctx: EnrichedBoundedContextIR): TableColumns[] {
  const pool = ctx.aggregates;
  const out: TableColumns[] = [];
  const fieldColumns = (fields: readonly FieldIR[], place: ListPlace): Column[] =>
    fields.flatMap((f): Column[] => {
      const lineage = lineageColumn(f);
      return [
        ...storedColumns(f, ctx, place).map((c) => ({
          column: c.column,
          member: `'${[f.name, ...c.path].join(".")}'`,
        })),
        ...(lineage ? [{ column: lineage.column, member: `the lineage of '${f.name}'` }] : []),
      ];
    });
  // A row below a tenant's row carries its tenant, on a live backend.
  const inTenant = (agg: EnrichedAggregateIR): Column[] =>
    rowTenantField(agg) && columnNamingInForce() !== "field-name"
      ? [{ column: TENANT_COLUMN, member: "the tenant the row belongs to" }]
      : [];
  const lists = (agg: EnrichedAggregateIR, owner: { name: string; fields: readonly FieldIR[] }) => {
    for (const vc of valueCollectionsFor(owner)) {
      out.push({
        table: vc.childTable,
        owner: `the rows of '${owner.name}.${vc.fieldName}'`,
        declaredName: `${owner.name}.${vc.fieldName}`,
        columns: [
          ...inTenant(agg),
          { column: vc.parentFk, member: `the key of its '${owner.name}'` },
          { column: "ordinal", member: "its place in the list" },
          ...elementColumns(vc.voName, ctx).map((c) => ({
            column: c.column,
            member: `'${c.path.join(".")}'`,
          })),
        ],
        origin: agg.origin,
      });
    }
  };
  for (const agg of pool) {
    if (keepsRowsInRuntimeTable(agg) || agg.persistedAs === "eventLog") continue;
    const shape = agg.savingShape ?? "relational";
    if (shape === "document" || (agg.isAbstract && !isTphBase(agg, pool))) continue;
    if (!isTphConcrete(agg, pool)) {
      const shared = isTphBase(agg, pool);
      // A subtype's fields sit in its root's table.  Two subtypes that declare the
      // same name share its column by design; a list has none to share.
      const fields = shared
        ? [agg, ...tphConcretesOf(agg, pool)]
            .flatMap((a) => a.fields)
            .filter((f) => storedColumns(f, ctx, "tables").length > 0)
        : agg.fields;
      const own = fields.filter((f, i) => fields.findIndex((g) => g.name === f.name) === i);
      out.push({
        table: tableNameFor(agg.name),
        owner: `aggregate '${agg.name}'`,
        declaredName: agg.name,
        columns: withCounter(agg, [
          ROW_ID,
          ...(shared ? [{ column: "kind", member: "the row's subtype" }] : []),
          ...fieldColumns(own, shape === "embedded" ? "row" : "tables"),
          ...(shape === "embedded"
            ? agg.contains.map((c) => ({ column: valueColumn(c.name), member: `'${c.name}'` }))
            : []),
        ]),
        origin: agg.origin,
      });
    }
    if (shape === "embedded" || agg.isAbstract) continue;
    lists(agg, agg);
    const root = isTphConcrete(agg, pool)
      ? (pool.find((b) => isTphBase(b, pool) && tphConcretesOf(b, pool).includes(agg)) ?? agg)
      : agg;
    for (const part of agg.parts) {
      const { owners, clauses } = partKeys(agg, part.name, root.name);
      out.push({
        table: tableNameFor(part.name),
        owner: `entity '${part.name}' of aggregate '${agg.name}'`,
        declaredName: part.name,
        columns: [
          ROW_ID,
          ...inTenant(agg),
          ...owners.map((o) => ({ column: o.column, member: `the key of its '${o.references}'` })),
          ...(clauses ? [{ column: CLAUSE_COLUMN, member: "the name of its containment" }] : []),
          ...fieldColumns(part.fields, "tables"),
        ],
        origin: agg.origin,
      });
      lists(agg, part);
    }
  }
  for (const wf of ctx.workflows) {
    if (!hasStateRow(wf)) continue;
    const scope = workflowInstanceRowScope(wf);
    out.push({
      table: workflowStateTableName(wf.name),
      owner: `workflow '${wf.name}'`,
      declaredName: wf.name,
      columns: [
        ...(scope ? [{ column: scope.column, member: "the tenant the run belongs to" }] : []),
        ...fieldColumns(wf.stateFields ?? [], "state"),
      ],
      origin: wf.origin,
    });
  }
  for (const proj of foldTables(ctx.projections)) {
    out.push({
      table: tableNameFor(proj.name),
      owner: `projection '${proj.name}'`,
      declaredName: proj.name,
      columns: [
        ...(foldTenancyFor(proj)?.metadata ?? []).map((m) => ({
          column: m.column,
          member: "the tenant the row belongs to",
        })),
        ...fieldColumns(proj.stateFields, "state"),
      ],
      origin: proj.origin,
    });
  }
  return out;
}

/** Two declarations of one field name in a shared table that are not stored alike. */
interface SplitField {
  readonly root: EnrichedAggregateIR;
  readonly field: string;
  readonly first: { readonly agg: string; readonly type: TypeIR };
  readonly second: { readonly agg: string; readonly type: TypeIR };
}

function splitFieldsOf(ctx: EnrichedBoundedContextIR): SplitField[] {
  const out: SplitField[] = [];
  /** How the field is stored; empty for a list, which has tables of its own. */
  const stored = (f: FieldIR): string =>
    storedColumns(f, ctx, "tables")
      .map((c) => `${c.column} ${JSON.stringify(c.columnType)} ${storedValue(c)}`)
      .join("\n");
  for (const root of ctx.aggregates.filter((a) => isTphBase(a, ctx.aggregates))) {
    const seen = new Map<string, { agg: string; type: TypeIR; stored: string }>();
    for (const agg of [root, ...tphConcretesOf(root, ctx.aggregates)]) {
      for (const f of agg.fields) {
        const own = { agg: agg.name, type: f.type, stored: stored(f) };
        const first = seen.get(f.name);
        if (own.stored === "" || first?.stored === own.stored) continue;
        if (first === undefined) seen.set(f.name, own);
        else out.push({ root, field: f.name, first, second: own });
      }
    }
  }
  return out;
}

/** What a column's type leaves open: the row a reference names, and the values an
 *  enum's check admits. */
function storedValue(c: { readonly type: TypeIR; readonly home?: string }): string {
  if (c.type.kind === "id") return `${c.type.context ?? c.home ?? ""}.${c.type.targetName} id`;
  return c.type.kind === "enum" ? c.type.name : "";
}

export function validateColumnNameCollisions(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const sys of loom.systems) {
    const hosts = contextHosts(sys);
    for (const ctx of sys.subdomains.flatMap((s) => s.contexts)) {
      const host = sys.deployables.find((d) => d.name === hosts.get(ctx.name));
      const { splits, tables } = withColumnNaming(columnNamingOf(host), () => ({
        splits: splitFieldsOf(ctx),
        tables: tableColumnsOf(ctx),
      }));
      for (const s of splits) {
        diags.push({
          severity: "error",
          code: "loom.column-name-collision",
          message: diagMessage("loom.column-name-collision#subtypes", {
            root: s.root.name,
            field: s.field,
            first: s.first.agg,
            firstType: typeLabel(s.first.type),
            second: s.second.agg,
            secondType: typeLabel(s.second.type),
          }),
          source: `${ctx.name}/${s.second.agg}`,
          origin: ctx.aggregates.find((a) => a.name === s.second.agg)?.origin,
        });
      }
      for (const t of tables) {
        const first = new Map<string, Column>();
        for (const c of t.columns) {
          const column = c.column.slice(0, PG_NAME_LENGTH);
          const taken = first.get(column);
          if (taken === undefined) {
            first.set(column, c);
            continue;
          }
          diags.push({
            severity: "error",
            code: "loom.column-name-collision",
            message:
              taken.column === c.column
                ? diagMessage("loom.column-name-collision", {
                    owner: t.owner,
                    first: taken.member,
                    second: c.member,
                    column,
                    table: t.table,
                  })
                : diagMessage("loom.column-name-collision#cut", {
                    owner: t.owner,
                    first: taken.member,
                    second: c.member,
                    column,
                    table: t.table,
                  }),
            source: `${ctx.name}/${t.declaredName}`,
            origin: t.origin,
          });
        }
      }
    }
  }
}

/** A member stored on the property or the column of the version counter a live backend keeps in every
 *  root's row (`countsRowVersion`).  With `is optimisticallyConcurrent` the counter is a
 *  member of the aggregate, and the macro expander judges the field. */
export function validateRowVersionCollisions(
  loom: EnrichedLoomModel,
  diags: LoomDiagnostic[],
): void {
  for (const sys of loom.systems) {
    const hosts = contextHosts(sys);
    for (const ctx of sys.subdomains.flatMap((s) => s.contexts)) {
      const naming = columnNamingOf(sys.deployables.find((d) => d.name === hosts.get(ctx.name)));
      if (naming === "field-name") continue;
      for (const agg of ctx.aggregates) {
        if (!countsRowVersion(agg) || aggregateIsVersioned(agg)) continue;
        const shape = effectiveSavingShape(agg, resolveDataSourceConfig(agg, ctx, sys));
        if (shape === "document") continue;
        // What is stored in the root's own row; a list or a part in a table of its own is not.
        const taken = withColumnNaming(naming, () =>
          [
            ...agg.fields.map((f) => ({
              member: f.name,
              origin: f.origin,
              columns: storedColumns(f, ctx, shape === "embedded" ? "row" : "tables").map(
                (c) => c.column,
              ),
            })),
            ...(shape === "embedded" ? agg.contains : []).map((c) => ({
              member: c.name,
              origin: undefined,
              columns: [valueColumn(c.name)],
            })),
          ].find(
            ({ member, columns }) =>
              columns.includes(ROW_VERSION_COLUMN) ||
              (columns.length > 0 && member === ROW_VERSION_FIELD),
          ),
        );
        if (taken === undefined) continue;
        diags.push({
          severity: "error",
          code: "loom.version-field-collision",
          message: diagMessage("loom.version-field-collision#counted", {
            field: taken.member,
            name: agg.name,
          }),
          source: `${ctx.name}/${agg.name}`,
          origin: taken.origin ?? agg.origin,
        });
      }
    }
  }
}
