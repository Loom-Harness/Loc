import { type HistoryKind, keepsHistory } from "../../../ir/plan/history-tables.js";
import type { BoundedContextIR } from "../../../ir/types/loom-ir.js";
import type { SystemIR } from "../../../ir/types/system.js";
import { resolveContextSchema } from "../../../ir/util/resolve-datasource.js";
import { upperFirst } from "../../../util/naming.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { barrel } from "../layout.js";

// The node backend's audit and provenance history tables.
//
// Each context with an audited target (or a `provenanced` field) keeps its own
// `audit_records` (`provenance_records`) table in its own schema, recorded in
// its context migration chain (`schemaFromModule`).  A row goes to the table
// of the TARGET aggregate's context.  The schema module declares one table per
// schema plus a lookup by context and aggregate (`auditRecordsOf.Sales.Order`),
// and every writer and reader goes through the lookup, so none of them needs
// to know which schema an aggregate's context lives in — and two same-named
// aggregates of two contexts on one deployable each reach their own context's
// table.  The MikroORM entities mirror
// it with one row entity per schema and `auditRecordRowOf` /
// `provenanceRecordRowOf`.

export type { HistoryKind };

/** One aggregate whose history rows go to the table in `schema`. */
export interface HistoryTarget {
  /** The aggregate's context. */
  readonly context: string;
  readonly aggregate: string;
  /** The schema of the aggregate's context; undefined when emitted without a
   *  system (the table is then unqualified). */
  readonly schema: string | undefined;
}

/** The targets of every context that keeps a `kind` history table
 *  (`keepsHistory`): each aggregate of such a context, against the context's
 *  schema. */
export function historyTargets(
  contexts: readonly BoundedContextIR[],
  sys: SystemIR | undefined,
  kind: HistoryKind,
): HistoryTarget[] {
  const out: HistoryTarget[] = [];
  for (const c of contexts) {
    if (!keepsHistory(c, kind)) continue;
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

const TABLE_STEM: Record<HistoryKind, string> = {
  audit: "AuditRecords",
  provenance: "ProvenanceRecords",
};
const ROW_STEM: Record<HistoryKind, string> = {
  audit: "AuditRecordRow",
  provenance: "ProvenanceRecordRow",
};

/** The Drizzle table const of one schema's history table. */
export function historyTableConst(kind: HistoryKind, schema: string | undefined): string {
  const stem = TABLE_STEM[kind];
  return schema === undefined
    ? `${stem[0]!.toLowerCase()}${stem.slice(1)}`
    : `${schemaStem(schema)}${stem}`;
}

/** The MikroORM row entity class of one schema's history table. */
export function historyRowClass(kind: HistoryKind, schema: string | undefined): string {
  const stem = ROW_STEM[kind];
  return schema === undefined ? stem : `${upperFirst(schemaStem(schema))}${stem}`;
}

/** The schema module's lookup of an aggregate's history table. */
export const HISTORY_TABLES_OF: Record<HistoryKind, string> = {
  audit: "auditRecordsOf",
  provenance: "provenanceRecordsOf",
};

/** The entities module's lookup of an aggregate's history row entity. */
export const HISTORY_ROWS_OF: Record<HistoryKind, string> = {
  audit: "auditRecordRowOf",
  provenance: "provenanceRecordRowOf",
};

/** The lookup's declaration: context → aggregate → the table (row entity) of
 *  the context's schema. */
export function renderHistoryLookup(
  kind: HistoryKind,
  targets: readonly HistoryTarget[],
  name: (kind: HistoryKind, schema: string | undefined) => string,
  lookupName: string,
): string {
  const contexts = [...new Set(targets.map((t) => t.context))];
  return [
    `export const ${lookupName} = {`,
    ...contexts.flatMap((c) => [
      `  ${c}: {`,
      ...targets
        .filter((t) => t.context === c)
        .map((t) => `    ${t.aggregate}: ${name(kind, t.schema)},`),
      `  },`,
    ]),
    `} as const;`,
  ].join("\n");
}

/** A writer's or reader's reference to the Drizzle history table of
 *  `context`'s aggregate `aggregate`, through the schema module namespace
 *  `schemaNs`. */
export function historyTableOf(
  kind: HistoryKind,
  context: string,
  aggregate: string,
  schemaNs: string,
): string {
  return `${schemaNs}.${HISTORY_TABLES_OF[kind]}.${context}.${aggregate}`;
}

/** A reference to the entities module's lookup of history row entities. */
export function historyRowsOf(kind: HistoryKind): string {
  return ref(tsNamed(barrel("entities"), HISTORY_ROWS_OF[kind]));
}

/** A writer's or reader's reference to the MikroORM row entity of `context`'s
 *  aggregate `aggregate`. */
export function historyRowOf(kind: HistoryKind, context: string, aggregate: string): string {
  return `${historyRowsOf(kind)}.${context}.${aggregate}`;
}
