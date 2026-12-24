// ---------------------------------------------------------------------------
// Entity history — the READ side of the `audited` command trail, node / Hono.
// (docs/audit.md; the shape + diff boundary live at IR level in
// `src/ir/util/audit-history.ts`, shared with the other four backends.)
//
// Two emitted pieces:
//
//   1. `audit/history.ts` — a per-project module with the `AuditEntry` /
//      `AuditFieldChange` wire types, their Zod response schemas, and the two
//      pure helpers the per-aggregate mappers call.  Shape-only: it carries no
//      aggregate knowledge, so one copy serves every audited aggregate.
//
//   2. A per-aggregate `<agg>AuditEntry(row)` mapper, emitted into the
//      aggregate's route file: it knows which fields a change entry may cover.
//
// The mapper asks nothing of its caller.  The rows are `AuditEntry` rows, shown
// as recorded: who may read them is decided ahead of the read, by
// `policy { read AuditEntry … }` (`auditTrailGate`), and a source field's
// `mask unless` or `sensitive(…)` is not applied to them again.
// ---------------------------------------------------------------------------

import { CHANGE_KIND } from "../../../ir/plan/change-audit.js";
import {
  CAUSE_WORKED_IN,
  type CopySource,
  copiesOperatingTenant,
  type PrincipalCopyEntry,
} from "../../../ir/plan/principal-copy.js";
import { genericInstanceName } from "../../../ir/stdlib/generics.js";
import type { AggregateIR, EnrichedAggregateIR, PayloadIR } from "../../../ir/types/loom-ir.js";
import {
  historyDiffFields,
  historySource,
  maskedHistoryFields,
} from "../../../ir/util/audit-history.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { NODE_MODULES } from "../layout.js";
import { canonicalIsoExpr } from "../repository-wire-builder.js";
import { TT } from "../ts-symbols.js";
import { historyTableOf } from "./history-tables.js";

/** Name of the per-aggregate row → wire-entry mapper emitted into the route
 *  file. */
export function historyMapperName(agg: EnrichedAggregateIR): string {
  return `${lowerFirst(agg.name)}AuditEntry`;
}

/** The per-project `auth/principal-copy.ts` module: `principalCopy(user)`,
 *  the copy of the caller every record keeps (`src/ir/plan/principal-copy.ts`)
 *  — the system principal's arm, then a request principal's. */
export function renderPrincipalCopyModule(copy: readonly PrincipalCopyEntry[]): string {
  const value = (s: CopySource): string => {
    switch (s.kind) {
      case "member":
        return `user.${s.member} ?? null`;
      case "home":
        return "homeOrgOf(user)";
      case "systemId":
        return JSON.stringify(s.value);
      case "flag":
        return String(s.value);
      case "absent":
        return "null";
      default: {
        const never: never = s;
        return never;
      }
    }
  };
  const fields = (arm: "request" | "system", pad: string) =>
    copy.map((e) => `${pad}${e.field}: ${value(e[arm])},`);
  const homes = copy.flatMap((e) => (e.request.kind === "home" ? [e.request.member] : []));
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    ...homes.flatMap((member) => [
      "/** The home tenant of each principal whose tenant claim names the tenant it",
      " *  works in, not the one its token belongs to. */",
      "const homes = new WeakMap<object, unknown>();",
      "",
      "/** Give the principal of a new frame the home tenant of the person behind it. */",
      "export function keepHomeOrg(principal: object, home: unknown): void {",
      "  homes.set(principal, home ?? null);",
      "}",
      "",
      "/** The tenant `user`'s token belongs to. */",
      "export function homeOrgOf(user: Record<string, unknown>): unknown {",
      `  return homes.has(user) ? homes.get(user) : (user.${member} ?? null);`,
      "}",
      "",
    ]),
    ...(copiesOperatingTenant(copy)
      ? [
          "/** The cause a system principal in tenant `from` keeps when it enters `tenant`:",
          " *  only one who worked there.  Anyone else stays behind, as after a delivery",
          " *  between two tenants. */",
          "export function enteringCause(",
          "  origin: { causedBy: string | null; cause?: Record<string, unknown> | null } | null,",
          "  from: string | null,",
          "  tenant: string,",
          "): { causedBy: string | null; cause: Record<string, unknown> | null } {",
          "  const cause = origin?.cause ?? null;",
          `  const workedIn = ${CAUSE_WORKED_IN.map((f) => `cause?.${f}`).join(" ?? ")} ?? null;`,
          "  if (from !== tenant && workedIn !== tenant) return { causedBy: null, cause: null };",
          "  return { causedBy: origin?.causedBy ?? null, cause };",
          "}",
          "",
        ]
      : []),
    "/** The copy of a principal every record keeps: a fixed shape, no other",
    " *  claim, and no claim declared `sensitive`. */",
    "export function principalCopy(user: Record<string, unknown>): Record<string, unknown> {",
    "  if (user.isSystem === true) {",
    "    return {",
    ...fields("system", "      "),
    "    };",
    "  }",
    "  return {",
    ...fields("request", "    "),
    "  };",
    "}",
  );
}

/** The per-project `audit/history.ts` module: wire types, Zod response schemas
 *  and the pure helpers.  Emitted once whenever the deployable serves any
 *  history read. */
export function renderAuditHistoryModule(paged: boolean): string {
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "//",
    "// Entity history — the read side of the `audited` command trail.  One entry",
    "// per SUCCESSFUL command (a failed command's transaction rolls back, taking",
    '// its audit row with it), so this answers "what changed", not "who tried".',
    'import { z } from "@hono/zod-openapi";',
    "",
    "/** One field-level change, derived from an entry's two snapshots at READ",
    " *  time.  `before` and `after` are opaque JSON: whatever the aggregate's wire",
    " *  DTO held for that key.  Both sides are nullable and both are meaningful —",
    " *  a `create` has no `before`, a `destroy` has no `after`. */",
    "export interface AuditFieldChange {",
    "  field: string;",
    "  before: unknown;",
    "  after: unknown;",
    "}",
    "",
    "/** One entry in an entity's history. */",
    "export interface AuditEntry {",
    "  auditId: string;",
    "  at: string;",
    "  action: string;",
    "  operationId: string;",
    "  actor: unknown;",
    "  correlationId: string | null;",
    "  changes: AuditFieldChange[];",
    "}",
    "",
    "/** One stored `audit_records` row, as the history query hands it back. */",
    "export interface AuditHistoryRow {",
    "  auditId: string;",
    "  operationId: string;",
    "  action: string;",
    "  actor: unknown;",
    "  before: unknown;",
    "  after: unknown;",
    "  at: Date;",
    "  correlationId: string | null;",
    "}",
    "",
    "export const AuditFieldChangeResponse = z",
    "  .object({",
    "    field: z.string(),",
    "    before: z.unknown().nullable(),",
    "    after: z.unknown().nullable(),",
    "  })",
    '  .openapi("AuditFieldChange");',
    "",
    "export const AuditEntryResponse = z",
    "  .object({",
    "    auditId: z.string(),",
    "    at: z.string(),",
    "    action: z.string(),",
    "    operationId: z.string(),",
    "    actor: z.unknown().nullable(),",
    "    correlationId: z.string().nullable(),",
    "    changes: z.array(AuditFieldChangeResponse),",
    "  })",
    '  .openapi("AuditEntry");',
    "",
    ...(paged
      ? [
          "/** One page of an entity's history. */",
          `export const ${HISTORY_PAGE_SCHEMA} = z`,
          "  .object({",
          "    items: z.array(AuditEntryResponse),",
          "    page: z.number().int(),",
          "    pageSize: z.number().int(),",
          "    total: z.number().int(),",
          "    totalPages: z.number().int(),",
          "  })",
          `  .openapi("${HISTORY_PAGE_SCHEMA}");`,
          "",
        ]
      : []),
    "/** Read one key out of a snapshot.  A missing key and an explicit null are",
    " *  the same thing here — a `create` row has no `before` object at all, and",
    " *  its fields must read as null rather than crash. */",
    "export function auditSnapshotValue(snapshot: unknown, key: string): unknown {",
    '  if (snapshot === null || typeof snapshot !== "object") return null;',
    "  return (snapshot as Record<string, unknown>)[key] ?? null;",
    "}",
    "",
    "/** Did this key actually change between the two snapshots?",
    " *",
    " *  Structural comparison via JSON, which is key-order sensitive — safe here",
    " *  because both snapshots come from the SAME `toWire` projection, whose key",
    " *  order is fixed by the aggregate's wire shape.  Comparing serialized form",
    " *  also means a value object or containment array compares by content rather",
    ' *  than by reference, which is what a reader expects of "changed". */',
    "export function auditValueChanged(before: unknown, after: unknown): boolean {",
    "  return JSON.stringify(before ?? null) !== JSON.stringify(after ?? null);",
    "}",
  );
}

/** A reference to a name of the entity-history module; a capitalised one is a
 *  type. */
const historyRef = (n: string): string =>
  (/^[A-Z]/.test(n) ? refType : ref)(tsNamed(NODE_MODULES.entityHistory, n));

/** The per-aggregate `row → AuditEntry` mapper: one change per field that moved. */
export function renderHistoryEntryMapper(
  payloads: readonly PayloadIR[],
  agg: EnrichedAggregateIR,
): string {
  return historyMapper(payloads, agg, {
    head: `function ${historyMapperName(agg)}`,
    returns: `: ${TT.AuditEntry}`,
    name: historyRef,
    result: (entry) => entry,
  });
}

/** The same mapper as an exported serializer, for a serializer module
 *  (`<aggregate>.history.wire.ts`): it marks the entry as one a route can
 *  answer.  The text holds import markers
 *  for `finalizeTsModule`. */
export function renderHistoryWire(
  payloads: readonly PayloadIR[],
  agg: EnrichedAggregateIR,
): string {
  return historyMapper(payloads, agg, {
    head: `export function ${historyWireName(agg)}`,
    returns: "",
    name: historyRef,
    result: (entry) => `${ref(tsNamed(NODE_MODULES.wire, "wire"))}(${entry})`,
  });
}

/** `employeeHistoryWire`. */
const historyWireName = (agg: { name: string }): string => `${lowerFirst(agg.name)}HistoryWire`;

/** Where a mapper stands: how it is declared, how it spells what it imports,
 *  and what it does with the entry it built. */
interface MapperForm {
  readonly head: string;
  readonly returns: string;
  readonly name: (
    n: "AuditHistoryRow" | "AuditFieldChange" | "auditSnapshotValue" | "auditValueChanged",
  ) => string;
  readonly result: (entry: string) => string;
}

function historyMapper(
  payloads: readonly PayloadIR[],
  agg: EnrichedAggregateIR,
  form: MapperForm,
): string {
  const snapshotValue = form.name("auditSnapshotValue");
  const valueChanged = form.name("auditValueChanged");
  const keys = historyDiffFields(payloads, agg).map((f) => JSON.stringify(f.name));
  const body: string[] = [
    `${form.head}(row: ${form.name("AuditHistoryRow")})${form.returns} {`,
    `  const changes: ${form.name("AuditFieldChange")}[] = [];`,
    `  for (const key of [${keys.join(", ")}]) {`,
    `    const before = ${snapshotValue}(row.before, key);`,
    `    const after = ${snapshotValue}(row.after, key);`,
    `    if (${valueChanged}(before, after)) changes.push({ field: key, before, after });`,
    `  }`,
  ];
  const entry = lines(
    "{",
    `    auditId: row.auditId,`,
    // The audit trail's `at` is a `datetime` on the WIRE, so it takes the same
    // canonical RS-4 form every other wire datetime does — a bare
    // `toISOString()` always pads the fraction to `.000`, which put node alone
    // against the other four on this endpoint (.NET regex-trims, java's
    // `Instant.toString()` and python's `iso()` omit a zero fraction) long after
    // F2-W-05 was closed on the aggregate `toWire` path.
    `    at: ${canonicalIsoExpr("row.at")},`,
    `    action: row.action,`,
    `    operationId: row.operationId,`,
    `    actor: row.actor ?? null,`,
    `    correlationId: row.correlationId,`,
    `    changes,`,
    "  }",
  );
  body.push(`  return ${form.result(entry)};`, "}");
  return lines(...body);
}

/** The page of a history read, as the contract names it (`pagedReturn`). */
export const HISTORY_PAGE_SCHEMA = genericInstanceName("paged", {
  kind: "primitive",
  name: "AuditEntry",
});

/** One page of a history read: the offset and size as the reader spells them. */
export interface HistoryPageSpelling {
  readonly limit: string;
  readonly offset: string;
}

/** How a module that reads history rows spells what the read names. */
export interface HistoryReadSpelling {
  readonly schema: string;
  readonly and: string;
  readonly eq: string;
  readonly db: string;
  /** The row's id, as text. */
  readonly id: string;
  /** The MikroORM row-entity lookup (`auditRecordRowOf`). */
  readonly rows: string;
}

/** The table a row's history is read from and the condition that picks its
 *  rows, as drizzle spells them. */
function historyScope(
  context: string,
  agg: EnrichedAggregateIR,
  { schema, and, eq, id }: HistoryReadSpelling,
): { table: string; where: string } {
  const type = JSON.stringify(agg.name);
  if (historySource(agg) === "audit-entries") {
    const table = `${schema}.auditEntries`;
    return {
      table,
      where: `${and}(${eq}(${table}.kind, ${JSON.stringify(CHANGE_KIND)}), ${eq}(${table}.targetType, ${type}), ${eq}(${table}.targetId, ${id}))`,
    };
  }
  const table = historyTableOf("audit", context, agg.name, schema);
  return {
    table,
    where: `${and}(${eq}(${table}.targetType, ${type}), ${eq}(${table}.targetId, ${id}))`,
  };
}

/** How many entries one row's history holds, as an awaited expression. */
export function historyCountExpr(
  context: string,
  agg: EnrichedAggregateIR,
  usingMikro: boolean,
  spelling: HistoryReadSpelling,
): string {
  if (usingMikro)
    return `await ${spelling.db}.count(${spelling.rows}.${context}.${agg.name}, { targetType: ${JSON.stringify(agg.name)}, targetId: ${spelling.id} })`;
  const { table, where } = historyScope(context, agg, spelling);
  return `await ${spelling.db}.$count(${table}, ${where})`;
}

/** The read of one row's history as an expression over several lines, the last
 *  one closing the statement.  With `page`, one page of it: entries of the same
 *  instant are then ordered by their id, so no entry falls between two pages or
 *  shows on both. */
export function historyRowsExpr(
  context: string,
  agg: EnrichedAggregateIR,
  usingMikro: boolean,
  spelling: HistoryReadSpelling,
  page?: HistoryPageSpelling,
): string[] {
  const { db, id, rows } = spelling;
  const window = (indent: string): string[] =>
    page ? [`${indent}.limit(${page.limit})`, `${indent}.offset(${page.offset})`] : [];
  const { table, where } = historyScope(context, agg, spelling);
  // A change-audited aggregate's history: the `change` entries of the row in
  // the context's built-in `audit_entries` table, as the rows the shared mapper
  // diffs.  The entry's `commandId` is the operation id.
  // Observers render on the drizzle save only
  // (`loom.observe-persistence-unsupported` refuses MikroORM), so this read is
  // drizzle's.
  if (historySource(agg) === "audit-entries") {
    return [
      "(",
      `  await ${db}`,
      `    .select()`,
      `    .from(${table})`,
      `    .where(${where})`,
      `    .orderBy(${table}.at${page ? `, ${table}.id` : ""})`,
      ...window("    "),
      `).map((r) => ({ auditId: r.id, operationId: r.commandId, action: r.action, actor: r.actor, before: r.before, after: r.after, at: r.at, correlationId: r.correlationId }));`,
    ];
  }
  if (usingMikro) {
    const options = page
      ? `{ orderBy: { at: "asc", auditId: "asc" }, limit: ${page.limit}, offset: ${page.offset} }`
      : `{ orderBy: { at: "asc" } }`;
    return [
      `await ${db}.find(${rows}.${context}.${agg.name}, { targetType: ${JSON.stringify(agg.name)}, targetId: ${id} }, ${options});`,
    ];
  }
  const lines = [
    `await ${db}`,
    `  .select()`,
    `  .from(${table})`,
    `  .where(${where})`,
    `  .orderBy(${table}.at${page ? `, ${table}.auditId` : ""})`,
    ...window("  "),
  ];
  return [...lines.slice(0, -1), `${lines[lines.length - 1]};`];
}

/** The exported per-aggregate history reader in the aggregate's routes module
 *  (`read<Agg>History`), which the derived route and a `queryHandler` body
 *  both call. */
export function historyReaderName(agg: { name: string }): string {
  return `read${agg.name}History`;
}

/** The exported reader of one page of the trail (`read<Agg>HistoryPage`): the
 *  history reader's arguments, then the page number and size.  It answers the
 *  paged envelope, or `null` where the whole read does. */
export function historyPageReaderName(agg: { name: string }): string {
  return `${historyReaderName(agg)}Page`;
}

/** The reader's call arguments — the principal only when the aggregate has a
 *  mask to apply. */
export function historyReaderArgs(
  payloads: readonly PayloadIR[],
  agg: AggregateIR,
  db: string,
  repo: string,
  id: string,
  principal: string,
): string {
  const args = [db, repo, id];
  if (maskedHistoryFields(payloads, agg).length > 0) args.push(principal);
  return args.join(", ");
}

/** True when the route handler must bind the fail-closed `__histUser`
 *  principal — i.e. when there is at least one masked field to drop. */
export function historyNeedsPrincipal(payloads: readonly PayloadIR[], agg: AggregateIR): boolean {
  return maskedHistoryFields(payloads, agg).length > 0;
}

/** True when this aggregate's route file needs the history machinery.  Kept
 *  beside the emitters so the route builder and the file-map assembly agree. */
export function aggregateServesHistoryRoute(
  payloads: readonly PayloadIR[],
  agg: EnrichedAggregateIR,
): boolean {
  return historyDiffFields(payloads, agg).length > 0;
}
