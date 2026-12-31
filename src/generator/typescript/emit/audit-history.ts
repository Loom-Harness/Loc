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
//   2. A per-aggregate serializer, `<agg>HistoryWire(row)` in the aggregate's
//      `<agg>.history.wire.ts`: it knows which fields a change entry may cover.
//
// The serializer asks nothing of its caller.  The rows are `AuditEntry` rows, shown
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
import type { BoundedContextIR, EnrichedAggregateIR } from "../../../ir/types/loom-ir.js";
import { historyDiffFields } from "../../../ir/util/audit-history.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { readOnlyRow } from "../gates-builder.js";
import { historyWireModule, NODE_MODULES } from "../layout.js";
import { servedHistoryLines, servedParam } from "../read-record.js";
import { canonicalIsoExpr } from "../repository-wire-builder.js";

/** The per-project `auth/principal-copy.ts` module: `principalCopy(user)`,
 *  the copy of the caller every record keeps (`src/ir/plan/principal-copy.ts`)
 *  — the system principal's arm, then a request principal's. */
export function renderPrincipalCopyModule(copy: readonly PrincipalCopyEntry[]): string {
  const value = (s: CopySource): string => {
    switch (s.kind) {
      case "member":
        return `user.${s.member} ?? null`;
      case "home":
        return "homeTenantOf(user)";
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
      "export function keepHomeTenant(principal: object, home: unknown): void {",
      "  homes.set(principal, home ?? null);",
      "}",
      "",
      "/** The tenant `user`'s token belongs to. */",
      "export function homeTenantOf(user: Record<string, unknown>): unknown {",
      `  return homes.has(user) ? homes.get(user) : (user.${member} ?? null);`,
      "}",
      "",
    ]),
    ...(copiesOperatingTenant(copy)
      ? [
          "/** The tenant the person `cause` is a copy of worked in when they raised it. */",
          "export const workedIn = (cause: Record<string, unknown> | null): unknown =>",
          `  ${CAUSE_WORKED_IN.map((f) => `cause?.${f}`).join(" ?? ")} ?? null;`,
          "",
          "/** The cause a system principal in tenant `from` keeps when it enters `tenant`:",
          " *  only one who worked there.  Anyone else stays behind, as after a delivery",
          " *  between two tenants. */",
          "export function enteringCause(",
          "  origin: { causedBy: string | null; cause?: Record<string, unknown> | null } | null,",
          "  from: string | null,",
          "  tenant: string,",
          "): { causedBy: string | null; cause: Record<string, unknown> | null } {",
          "  const cause = origin?.cause ?? null;",
          "  if (from !== tenant && workedIn(cause) !== tenant) return { causedBy: null, cause: null };",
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
    " *  because both snapshots come from the SAME serializer, whose key",
    " *  order is fixed by the aggregate's wire shape.  Comparing serialized form",
    " *  also means a value object or containment array compares by content rather",
    ' *  than by reference, which is what a reader expects of "changed". */',
    "export function auditValueChanged(before: unknown, after: unknown): boolean {",
    "  return JSON.stringify(before ?? null) !== JSON.stringify(after ?? null);",
    "}",
  );
}

const history = (name: string) => tsNamed(NODE_MODULES.entityHistory, name);

/** The serializer of one entry, called by the readers. */
export const historyWireRef = (agg: { name: string }): string =>
  ref(tsNamed(historyWireModule(agg.name), historyWireName(agg)));

/** `orderHistoryWire`. */
const historyWireName = (agg: { name: string }): string => `${lowerFirst(agg.name)}HistoryWire`;

/** `<aggregate>.history.wire.ts`: `row → AuditEntry`, one change per field that
 *  moved, marked as a value a route can answer. */
export function renderHistoryWire(ctx: BoundedContextIR, agg: EnrichedAggregateIR): string {
  // A recorded entry names the row it is of to the answer that holds it.
  const served = servedHistoryLines(agg, ctx);
  const row = readOnlyRow(agg, ctx);
  const snapshotValue = ref(history("auditSnapshotValue"));
  const keys = historyDiffFields(ctx.payloads, agg).map((f) => JSON.stringify(f.name));
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "",
    `/** One entry of the history of a row of ${agg.name}, as recorded: who may read the trail is`,
    " *  decided ahead of the read. */",
    `export function ${historyWireName(agg)}(row: ${refType(history("AuditHistoryRow"))}${served.length > 0 ? `, current: ${row}${servedParam()}` : ""}) {`,
    `  const changes: ${refType(history("AuditFieldChange"))}[] = [];`,
    `  for (const key of [${keys.join(", ")}]) {`,
    `    const before = ${snapshotValue}(row.before, key);`,
    `    const after = ${snapshotValue}(row.after, key);`,
    `    if (${ref(history("auditValueChanged"))}(before, after)) changes.push({ field: key, before, after });`,
    "  }",
    ...served.map((l) => `  ${l}`),
    `  return ${ref(tsNamed(NODE_MODULES.wire, "wire"))}({`,
    "    auditId: row.auditId,",
    // A `datetime` on the wire takes the canonical RS-4 form: a bare
    // `toISOString()` always pads the fraction to `.000`.
    `    at: ${canonicalIsoExpr("row.at")},`,
    "    action: row.action,",
    "    operationId: row.operationId,",
    "    actor: row.actor ?? null,",
    "    correlationId: row.correlationId,",
    "    changes,",
    "  });",
    "}",
  );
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
  /** The context's audit table, as the module names it. */
  readonly table: string;
  readonly and: string;
  readonly eq: string;
  readonly db: string;
  /** The row's id, as text. */
  readonly id: string;
}

/** A row's history is the `change` entries naming it in the context's built-in
 *  `audit_entries` table.  Observers write them, and render on the drizzle save
 *  only (`loom.observe-persistence-unsupported` refuses MikroORM), so the read
 *  is drizzle's. */
function historyScope(
  agg: EnrichedAggregateIR,
  { table, and, eq, id }: HistoryReadSpelling,
): { table: string; where: string } {
  return {
    table,
    where: `${and}(${eq}(${table}.kind, ${JSON.stringify(CHANGE_KIND)}), ${eq}(${table}.targetType, ${JSON.stringify(agg.name)}), ${eq}(${table}.targetId, ${id}))`,
  };
}

/** How many entries one row's history holds, as an awaited expression. */
export function historyCountExpr(agg: EnrichedAggregateIR, spelling: HistoryReadSpelling): string {
  const { table, where } = historyScope(agg, spelling);
  return `await ${spelling.db}.$count(${table}, ${where})`;
}

/** The read of one row's history as an expression over several lines, the last
 *  one closing the statement: the entries as the rows the serializer diffs, an
 *  entry's `commandId` being the operation id.  Entries of the same instant are
 *  ordered by their id, a UUIDv7, so they keep the order one process wrote them
 *  in, and no entry falls between two pages or shows on both.  With `page`, one
 *  page of it. */
export function historyRowsExpr(
  agg: EnrichedAggregateIR,
  spelling: HistoryReadSpelling,
  page?: HistoryPageSpelling,
): string[] {
  const { table, where } = historyScope(agg, spelling);
  return [
    "(",
    `  await ${spelling.db}`,
    `    .select()`,
    `    .from(${table})`,
    `    .where(${where})`,
    `    .orderBy(${table}.at, ${table}.id)`,
    ...(page ? [`    .limit(${page.limit})`, `    .offset(${page.offset})`] : []),
    `).map((r) => ({ auditId: r.id, operationId: r.commandId, action: r.action, actor: r.actor, before: r.before, after: r.after, at: r.at, correlationId: r.correlationId }));`,
  ];
}
