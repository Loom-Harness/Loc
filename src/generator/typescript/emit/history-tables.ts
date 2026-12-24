import { keepsHistory } from "../../../ir/plan/history-tables.js";
import type { BoundedContextIR } from "../../../ir/types/loom-ir.js";
import type { SystemIR } from "../../../ir/types/system.js";
import { resolveContextSchema } from "../../../ir/util/resolve-datasource.js";
import { upperFirst } from "../../../util/naming.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { barrel } from "../layout.js";

// The node backend's provenance history tables.  (Audit entries are rows of the
// built-in `AuditEntry` aggregate, an ordinary table.)
//
// Each context with a `provenanced` field keeps its own `provenance_records`
// table in its own schema, recorded in its context migration chain
// (`schemaFromModule`).  A row goes to the table of the TARGET aggregate's
// context.  The schema module declares one table per schema plus a lookup by
// context and aggregate (`provenanceRecordsOf.Sales.Order`),
// and every writer and reader goes through the lookup, so none of them needs
// to know which schema an aggregate's context lives in — and two same-named
// aggregates of two contexts on one deployable each reach their own context's
// table.  The MikroORM entities mirror
// it with one row entity per schema and `provenanceRecordRowOf`.

/** One aggregate whose history rows go to the table in `schema`. */
export interface HistoryTarget {
  /** The aggregate's context. */
  readonly context: string;
  readonly aggregate: string;
  /** The schema of the aggregate's context; undefined when emitted without a
   *  system (the table is then unqualified). */
  readonly schema: string | undefined;
}

/** The targets of every context that keeps a provenance history table
 *  (`keepsHistory`): each aggregate of such a context, against the context's
 *  schema. */
export function historyTargets(
  contexts: readonly BoundedContextIR[],
  sys: SystemIR | undefined,
): HistoryTarget[] {
  const out: HistoryTarget[] = [];
  for (const c of contexts) {
    if (!keepsHistory(c, "provenance")) continue;
    const schema = sys ? resolveContextSchema(c, sys) : undefined;
    for (const a of c.aggregates) out.push({ context: c.name, aggregate: a.name, schema });
  }
  return out;
}

/** The distinct schemas of `targets`, first-seen order. */
export function historySchemas(targets: readonly HistoryTarget[]): (string | undefined)[] {
  const out: (string | undefined)[] = [];
  for (const t of targets) if (!out.includes(t.schema)) out.push(t.schema);
  return out;
}

function schemaStem(schema: string): string {
  return schema
    .split(/[^a-zA-Z0-9]/)
    .filter(Boolean)
    .map((part, i) => (i === 0 ? part.toLowerCase() : upperFirst(part)))
    .join("");
}

/** The Drizzle table const of one schema's history table. */
export function historyTableConst(schema: string | undefined): string {
  return schema === undefined ? "provenanceRecords" : `${schemaStem(schema)}ProvenanceRecords`;
}

/** The MikroORM row entity class of one schema's history table. */
export function historyRowClass(schema: string | undefined): string {
  return `${schema === undefined ? "" : upperFirst(schemaStem(schema))}ProvenanceRecordRow`;
}

/** The schema module's lookup of an aggregate's history table. */
export const HISTORY_TABLES_OF = "provenanceRecordsOf";

/** The entities module's lookup of an aggregate's history row entity. */
export const HISTORY_ROWS_OF = "provenanceRecordRowOf";

/** The lookup's declaration: context → aggregate → the table (row entity) of
 *  the context's schema. */
export function renderHistoryLookup(
  targets: readonly HistoryTarget[],
  name: (schema: string | undefined) => string,
  lookupName: string,
): string {
  const contexts = [...new Set(targets.map((t) => t.context))];
  return [
    `export const ${lookupName} = {`,
    ...contexts.flatMap((c) => [
      `  ${c}: {`,
      ...targets
        .filter((t) => t.context === c)
        .map((t) => `    ${t.aggregate}: ${name(t.schema)},`),
      `  },`,
    ]),
    `} as const;`,
  ].join("\n");
}

/** A writer's or reader's reference to the Drizzle history table of
 *  `context`'s aggregate `aggregate`, through the schema module namespace
 *  `schemaNs`. */
export function historyTableOf(context: string, aggregate: string, schemaNs: string): string {
  return `${schemaNs}.${HISTORY_TABLES_OF}.${context}.${aggregate}`;
}

/** A writer's or reader's reference to the MikroORM row entity of `context`'s
 *  aggregate `aggregate`. */
export function historyRowOf(context: string, aggregate: string): string {
  return `${ref(tsNamed(barrel("entities"), HISTORY_ROWS_OF))}.${context}.${aggregate}`;
}
