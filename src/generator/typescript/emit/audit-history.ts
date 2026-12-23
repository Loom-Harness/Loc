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
//   2. A per-aggregate `<agg>AuditEntry(row, currentUser)` mapper, emitted into
//      the aggregate's route file (it needs the aggregate's field set and — the
//      point of the exercise — its `mask unless` predicates, which render
//      against the same `User` type the route file already imports).
//
// ── Why the mapper is per-aggregate and per-caller ─────────────────────────
// An audit row's `before`/`after` snapshots are written server-side INSIDE the
// command's transaction.  There is no caller there to mask against, so they
// hold RAW values for every field the wire DTO had — including every
// `mask unless` field.  The mapper is the only place a caller enters the
// picture, so it is where masking has to happen.
//
// A masked field's change entry is DROPPED, never emitted-and-redacted.  A
// redacted-but-present entry still discloses THAT the field changed, when, and
// by whom; "the admin changed `salary` on the 3rd" is the leak, not just the
// number.  Fail-closed on a null principal, exactly like `toWireMasked`.
// ---------------------------------------------------------------------------

import {
  AUDIT_SENSITIVE_MARKER,
  auditRowTenant,
  auditSensitiveFields,
} from "../../../ir/plan/audit-snapshot.js";
import { CHANGE_KIND } from "../../../ir/plan/change-audit.js";
import type { CopySource, PrincipalCopyEntry } from "../../../ir/plan/principal-copy.js";
import type { AggregateIR, EnrichedAggregateIR, PayloadIR } from "../../../ir/types/loom-ir.js";
import {
  historyDiffFields,
  historySource,
  maskedHistoryFields,
  unmaskedHistoryFields,
} from "../../../ir/util/audit-history.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { authModule, NODE_MODULES, obsModule } from "../layout.js";
import { renderTsExpr } from "../render-expr.js";
import { canonicalIsoExpr } from "../repository-wire-builder.js";
import { TT } from "../ts-symbols.js";
import { historyTableOf } from "./history-tables.js";

/** Name of the per-aggregate row → wire-entry mapper emitted into the route
 *  file. */
export function historyMapperName(agg: EnrichedAggregateIR): string {
  return `${lowerFirst(agg.name)}AuditEntry`;
}

/** The per-project `audit/actor.ts` module: `auditActor()`, the audit row's
 *  `actor` — the copy of the bound principal (`auth/principal-copy.ts`), or
 *  null when none is bound.  `auth` is false on a deployable with no auth,
 *  where there is never an actor. */
export function renderAuditActorModule(
  auth: boolean,
  /** The tagged fields per audited aggregate (`auditSensitiveFields`); only
   *  aggregates with one are listed. */
  sensitive: ReadonlyMap<string, readonly string[]> = new Map(),
): string {
  const body = auth
    ? [
        "  const user = requestContext()?.currentUser as Record<string, unknown> | null | undefined;",
        "  return user == null ? null : principalCopy(user);",
      ]
    : ["  return null;"];
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    ...(auth
      ? [
          `import { principalCopy } from "${authModule("principal-copy")}";`,
          `import { requestContext } from "${obsModule("als")}";`,
          "",
        ]
      : []),
    "/** The audit row's `actor`: the copy of the bound principal, or null when",
    " *  no principal is bound. */",
    "export function auditActor(): Record<string, unknown> | null {",
    ...body,
    "}",
    "",
    "/** The audit row's `operating_org`: the org the command ran in, or null. */",
    "export function auditOperatingOrg(): string | null {",
    ...(auth
      ? [
          "  const user = requestContext()?.currentUser as { operatingOrg?: string } | null | undefined;",
          "  return user?.operatingOrg || null;",
        ]
      : ["  return null;"]),
    "}",
    ...(sensitive.size > 0 ? ["", ...renderAuditSnapshotsFn(sensitive)] : []),
  );
}

/** `auditSnapshots(type, before, after)` — the audit row's two snapshots with
 *  every `sensitive(…)` value left out and the names of the changed ones kept
 *  under the marker (`src/ir/plan/audit-snapshot.ts`). */
function renderAuditSnapshotsFn(sensitive: ReadonlyMap<string, readonly string[]>): string[] {
  const marker = JSON.stringify(AUDIT_SENSITIVE_MARKER);
  return [
    "/** The `sensitive(…)` fields an audit snapshot never holds, per aggregate. */",
    "const SENSITIVE: Record<string, readonly string[]> = {",
    ...[...sensitive].map(([agg, fields]) => `  ${agg}: ${JSON.stringify(fields)},`),
    "};",
    "",
    "/** The audit row's snapshots with the tagged values left out: only the",
    " *  names of the tagged fields that changed are kept, in the after snapshot",
    " *  (the before snapshot when there is no after). */",
    "export function auditSnapshots(",
    "  type: string,",
    "  before: unknown,",
    "  after: unknown,",
    "): { before: unknown; after: unknown } {",
    "  const tagged = SENSITIVE[type] ?? [];",
    "  const read = (s: unknown) =>",
    '    s !== null && typeof s === "object" ? (s as Record<string, unknown>) : null;',
    "  const b = read(before);",
    "  const a = read(after);",
    "  const changed = tagged.filter(",
    "    (k) => JSON.stringify(b?.[k] ?? null) !== JSON.stringify(a?.[k] ?? null),",
    "  );",
    "  const strip = (s: Record<string, unknown> | null, mark: boolean) => {",
    "    if (s === null) return null;",
    "    const out = { ...s };",
    "    for (const k of tagged) delete out[k];",
    `    if (mark) out[${marker}] = changed;`,
    "    return out;",
    "  };",
    "  return { before: strip(b, a === null), after: strip(a, a !== null) };",
    "}",
  ];
}

/** The `tenantId` / `operatingOrg` members of one audit row insert for a row
 *  of `agg` bound to `subject` (`auditRowTenant`, ruling 249). */
export function auditTenancyMembers(
  agg: AggregateIR | undefined,
  subject: string,
  operatingOrg: string,
): string[] {
  const t = agg ? auditRowTenant(agg) : undefined;
  const tenant =
    t === undefined
      ? "null"
      : t.kind === "self"
        ? `String(${subject}.id)`
        : `(${subject}.${t.field} || ${operatingOrg}) ?? null`;
  return [`tenantId: ${tenant},`, `operatingOrg: ${operatingOrg},`];
}

/** The `before` / `after` members of one audit row insert: the snapshots as
 *  they are, or — for an aggregate with a `sensitive(…)` field — through
 *  `auditSnapshots`, which leaves the tagged values out. */
export function auditSnapshotMembers(
  agg: Pick<AggregateIR, "name" | "fields">,
  before: string,
  after: string,
  call = "auditSnapshots",
): string[] {
  if (auditSensitiveFields(agg).length === 0) return [`before: ${before},`, `after: ${after},`];
  return [`...${call}(${JSON.stringify(agg.name)}, ${before}, ${after}),`];
}

/** The per-project `auth/principal-copy.ts` module: `principalCopy(user)`,
 *  the copy of the caller every record keeps (`src/ir/plan/principal-copy.ts`)
 *  — the system principal's arm, then a request principal's. */
export function renderPrincipalCopyModule(copy: readonly PrincipalCopyEntry[]): string {
  const value = (s: CopySource): string => {
    switch (s.kind) {
      case "member":
        return `user.${s.member} ?? null`;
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
  return lines(
    "// Auto-generated.  Do not edit by hand.",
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
export function renderAuditHistoryModule(): string {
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

/** The per-aggregate `row → AuditEntry` mapper, with the masking pass folded
 *  in.  Unmasked diff fields run through one loop; each masked field gets its
 *  own predicate-guarded block, so a caller who fails the predicate sees no
 *  entry for it at all. */
export function renderHistoryEntryMapper(
  payloads: readonly PayloadIR[],
  agg: EnrichedAggregateIR,
): string {
  return historyMapper(payloads, agg, {
    head: `function ${historyMapperName(agg)}`,
    returns: ": AuditEntry",
    user: `import("${authModule("user-types")}").User`,
    name: (n) => n,
    result: (entry) => entry,
  });
}

/** The same mapper as an exported serializer, for a serializer module
 *  (`<aggregate>.history.wire.ts`): it masks for its caller already, and marks
 *  the entry as such, so a route can answer it.  The text holds import markers
 *  for `finalizeTsModule`. */
export function renderHistoryWire(
  payloads: readonly PayloadIR[],
  agg: EnrichedAggregateIR,
): string {
  const history = (n: string) => tsNamed(NODE_MODULES.entityHistory, n);
  return historyMapper(payloads, agg, {
    head: `export function ${historyWireName(agg)}`,
    returns: "",
    user: TT.User,
    name: (n) => (/^[A-Z]/.test(n) ? refType(history(n)) : ref(history(n))),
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
  readonly user: string;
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
  // A `sensitive(…)` field's value is never in the snapshots: its entry is
  // the recorded name alone, with no values (`src/ir/plan/audit-snapshot.ts`).
  const tagged = new Set(auditSensitiveFields(agg));
  const unmasked = unmaskedHistoryFields(payloads, agg).filter((f) => !tagged.has(f.name));
  const unmaskedTagged = unmaskedHistoryFields(payloads, agg).filter((f) => tagged.has(f.name));
  const masked = maskedHistoryFields(payloads, agg);
  const marker = JSON.stringify(AUDIT_SENSITIVE_MARKER);
  const changedNamed = (name: string) => `__sensitiveChanged.includes(${JSON.stringify(name)})`;
  const body: string[] = [
    // The principal parameter exists only when there is a mask to apply.  A
    // mask-free aggregate takes none — which also keeps the mapper off
    // `auth/user-types`, a module that is emitted only under `auth: required`.
    // (A `mask unless` predicate reads `currentUser`, so a masked aggregate
    // always has auth and the module is always there.)  The type is referenced
    // inline rather than via a top-level import, matching how the mask-aware
    // response routes bind `__maskUser`.
    masked.length > 0
      ? `${form.head}(row: ${form.name("AuditHistoryRow")}, currentUser: ${form.user} | null)${form.returns} {`
      : `${form.head}(row: ${form.name("AuditHistoryRow")})${form.returns} {`,
    `  const changes: ${form.name("AuditFieldChange")}[] = [];`,
    ...(tagged.size > 0
      ? [
          `  const __sensitiveChanged = ((${snapshotValue}(row.after, ${marker}) ?? ${snapshotValue}(row.before, ${marker}) ?? []) as string[]);`,
        ]
      : []),
  ];
  if (unmasked.length > 0) {
    const keys = unmasked.map((f) => JSON.stringify(f.name)).join(", ");
    body.push(
      `  for (const key of [${keys}]) {`,
      `    const before = ${snapshotValue}(row.before, key);`,
      `    const after = ${snapshotValue}(row.after, key);`,
      `    if (${valueChanged}(before, after)) changes.push({ field: key, before, after });`,
      `  }`,
    );
  }
  for (const f of unmaskedTagged) {
    body.push(
      `  if (${changedNamed(f.name)}) changes.push({ field: ${JSON.stringify(f.name)}, before: null, after: null });`,
    );
  }
  for (const f of masked) {
    // `maskUnless` is a `currentUser`-only predicate — the SAME one
    // `toWireMasked` applies on the entity read, so history can never disclose
    // a field the entity read would have hidden.  Fail-closed on a null
    // principal; the whole block is skipped rather than the value nulled.
    const pred = renderTsExpr(f.maskUnless!, { thisName: "this", principalExpr: "currentUser" });
    body.push(
      `  // \`${f.name}\`: \`mask unless\` — the change entry is DROPPED, not redacted.`,
      `  // A redacted-but-present entry would still disclose that it changed, when,`,
      `  // and by whom, which is the disclosure the mask exists to prevent.`,
      `  if (currentUser !== null && (${pred})) {`,
      ...(tagged.has(f.name)
        ? [
            `    if (${changedNamed(f.name)}) changes.push({ field: ${JSON.stringify(f.name)}, before: null, after: null });`,
          ]
        : [
            `    const before = ${snapshotValue}(row.before, ${JSON.stringify(f.name)});`,
            `    const after = ${snapshotValue}(row.after, ${JSON.stringify(f.name)});`,
            `    if (${valueChanged}(before, after))`,
            `      changes.push({ field: ${JSON.stringify(f.name)}, before, after });`,
          ]),
      `  }`,
    );
  }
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
  // diffs.  The entry's `commandId` is the operation id; the store keeps no
  // correlation id.  Observers render on the drizzle save only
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
      `).map((r) => ({ auditId: r.id, operationId: r.commandId, action: r.action, actor: r.actor, before: r.before, after: r.after, at: r.at, correlationId: null }));`,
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
