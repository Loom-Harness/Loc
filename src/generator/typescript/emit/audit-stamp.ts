// ---------------------------------------------------------------------------
// Persist-time audit stamping (node / Hono · drizzle).
//
// Stamping (createdAt/createdBy/updatedAt/updatedBy) lives in the persistence
// layer, not the domain method or the route handler.  The generated Drizzle
// `save()` is an UPSERT, so ONE stamped save covers both lifecycles:
//   - insert branch  (`.values(stampInsert<Agg>(row))`)   → stamp all create+update fields
//   - conflict branch (`set: stampUpdate<Agg>(row)`)       → stamp only the update fields,
//                                                            createdAt/createdBy preserved (immutable)
//
// The principal comes from the ambient request context (`requestContext().actorId`,
// AsyncLocalStorage in obs/als) — no `currentUser` threading.  A save with no
// user behind it (a seed, a timer, a reactor) is still stamped (ruling 252): a
// principal stamp takes the user whose request caused it (`causedBy`, the
// system frame's actor id), else the all-zero system id, and `updatedAt` moves
// on every save.  A claim-valued stamp has no claim to read there, so it is
// left as the row holds it.
//
// Emitted once per project as `db/audit-stamp.ts`, holding ONE pair of
// functions per audited aggregate (`stampInsert<Agg>` / `stampUpdate<Agg>`).
// A stamp belongs to the aggregate it was declared on (directly, through a
// capability it implements, or propagated from its context — expansion has
// already resolved all three into `contextStamps`), so each save applies only
// its own aggregate's stamped columns: a `stamp onCreate { author := … }` on
// one aggregate never lands on another aggregate's rows.
//
// A stamp value is evaluated against the domain instance being saved — `this`
// in a stamp body is that aggregate.  A value reading the aggregate's own
// fields, derived values or `function`s (`dueAt := now() + hours(slaHours())`)
// renders as `aggregate.<member>`, and the helper takes the instance as a
// second argument; every save site has it in scope as `aggregate`.
// ---------------------------------------------------------------------------

import { scopeTenant } from "../../../ir/plan/tenant-scope.js";
import type { ContextStampIR, EnrichedAggregateIR, ExprIR } from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { missingClaimMessage, requiredClaimStamps } from "../../../ir/util/principal-stamp.js";
import { stampsReadAggregate } from "../../../ir/util/stamp-self-read.js";
import { stampEventsFor } from "../../../ir/util/stamped-fields.js";
import { lines } from "../../../util/code-builder.js";
import { tsImportSlot } from "../../_imports/ts.js";
import { aggregateModule, authModule, NODE_MODULES, obsModule } from "../layout.js";
import { renderTsExpr, type TsRenderContext } from "../render-expr.js";
import { T, TT } from "../ts-symbols.js";

/** The name every save site binds the domain instance to, and the helper's
 *  second parameter — stamp values reading the aggregate render against it. */
const INSTANCE = "aggregate";
const INSTANCE_CTX: TsRenderContext = { thisName: INSTANCE };

/** A single stamp field and the save-site expression that fills it. */
interface StampEntry {
  field: string;
  /** `ctx.actorId` for a bare `currentUser` value, `currentUser.<claim>` for a
   *  claim-valued principal stamp (read off the ambient principal the helper
   *  binds), else the rendered expression (e.g. `now()` → `new Date()`, a
   *  self read → `aggregate.<member>`). */
  valueExpr: string;
  /** True when the value reads a claim off the principal
   *  (`currentUser.<member>`) — the helper must bind the full ambient
   *  principal, not just the actor id. */
  usesPrincipalClaim: boolean;
}

/** A bare `currentUser` stamp value (`createdBy := currentUser`) — the
 *  principal-ID case, stamped from the ambient `ctx.actorId`.  A member
 *  access (`tenantId := currentUser.tenantId`) is NOT bare: it must read
 *  that claim off the full ambient principal instead (collapsing it to the
 *  actor id stamps a guid the tenancy read filter never matches). */
function isBareCurrentUserRef(value: ExprIR): boolean {
  return value.kind === "ref" && value.refKind === "current-user";
}

/** True when the aggregate carries lifecycle stamps (`stamp onCreate`/`onUpdate`,
 *  incl. the `timestamped` / `attributed` macro) — the signal that its `save()` stamps. */
export function aggregateIsAudited(agg: EnrichedAggregateIR): boolean {
  return (agg.contextStamps?.length ?? 0) > 0;
}

function entriesFor(
  stamps: ContextStampIR[] | undefined,
  event: "create" | "update",
): StampEntry[] {
  return (stamps ?? [])
    .filter((s) => s.event === event)
    .flatMap((s) => s.assignments)
    .map((a) => ({
      field: a.field,
      // A `currentUser` value reads the ambient principal at save time; the
      // request-scope guard (helper-level) keeps a system/seed save unstamped.
      // Bare `currentUser` → the actor id; `currentUser.<claim>` → the claim
      // read off the `currentUser` local the helper binds from the ambient
      // context (renderTsExpr's `current-user` arm emits `currentUser`).
      // Self reads render against the domain instance parameter.
      valueExpr: isBareCurrentUserRef(a.value) ? "actorId" : renderTsExpr(a.value, INSTANCE_CTX),
      usesPrincipalClaim: !isBareCurrentUserRef(a.value) && exprUsesCurrentUser(a.value),
    }));
}

/** The insert-branch field set: the create-event fields only.  Deduped by
 *  field name. */
export function insertStampEntries(agg: EnrichedAggregateIR): StampEntry[] {
  const byField = new Map<string, StampEntry>();
  for (const ev of stampEventsFor("insert")) {
    for (const e of entriesFor(agg.contextStamps, ev)) byField.set(e.field, e);
  }
  return [...byField.values()];
}

/** The conflict-branch field set: only the update-event fields.  The
 *  create-only fields (createdAt/createdBy) are deliberately omitted so the
 *  upsert's `set` leaves them at their on-disk values — the drizzle analog of
 *  `@Column(updatable = false)` / EF's create-only switch arm. */
export function updateStampEntries(agg: EnrichedAggregateIR): StampEntry[] {
  const byField = new Map<string, StampEntry>();
  for (const ev of stampEventsFor("update")) {
    for (const e of entriesFor(agg.contextStamps, ev)) byField.set(e.field, e);
  }
  return [...byField.values()];
}

/** Which upsert branch a helper stamps: the insert branch applies the
 *  create rules, the update branch the update rules. */
type StampBranch = "insert" | "update";

/** True when one of `agg`'s stamp values applied on `branch` reads the
 *  aggregate itself — a field, a derived value, the id, or a call to one of
 *  its own `function`s (`dueAt := now() + hours(slaHours())`).  Such a stamp
 *  renders against the domain instance being saved, so that branch's helper
 *  takes the instance as a second argument and the save site passes
 *  `aggregate`. */
function stampReadsAggregate(agg: EnrichedAggregateIR, branch: StampBranch): boolean {
  return stampsReadAggregate(agg.contextStamps, stampEventsFor(branch));
}

/** `agg`'s insert-stamp helper name in `db/audit-stamp.ts`. */
function stampInsertFn(agg: EnrichedAggregateIR): string {
  return `stampInsert${agg.name}`;
}

/** `agg`'s update-stamp helper name in `db/audit-stamp.ts`. */
function stampUpdateFn(agg: EnrichedAggregateIR): string {
  return `stampUpdate${agg.name}`;
}

function instanceArg(agg: EnrichedAggregateIR, branch: StampBranch): string {
  return stampReadsAggregate(agg, branch) ? `, ${INSTANCE}` : "";
}

/** The save-site call stamping a row about to be INSERTed for `agg`. */
export function stampInsertCall(agg: EnrichedAggregateIR, row: string): string {
  return `${stampInsertFn(agg)}(${row}${instanceArg(agg, "insert")})`;
}

/** True when an `onUpdate` stamp writes a field no `onCreate` stamp writes: a
 *  single `em.upsert` payload cannot carry it (the payload is also the INSERT
 *  row, which must not run the update stamp), so the save probes for the
 *  existing row first. */
export function hasUpdateOnlyStamps(agg: EnrichedAggregateIR): boolean {
  const created = new Set(insertStampEntries(agg).map((e) => e.field));
  return updateStampEntries(agg).some((e) => !created.has(e.field));
}

/** The `em.upsert` payload of an audited aggregate: the insert-stamped row,
 *  overlaid with the update stamps when `existedVar` says the row exists. */
export function stampUpsertCall(agg: EnrichedAggregateIR, row: string, existedVar: string): string {
  const insert = stampInsertCall(agg, row);
  if (!hasUpdateOnlyStamps(agg)) return insert;
  return `${existedVar} ? { ...${insert}, ...${stampUpdateCall(agg, row)} } : ${insert}`;
}

/** The save-site call stamping a row about to be UPDATEd for `agg`. */
export function stampUpdateCall(agg: EnrichedAggregateIR, row: string): string {
  return `${stampUpdateFn(agg)}(${row}${instanceArg(agg, "update")})`;
}

/** The whole-blob write of a document aggregate's UPDATE: the `data` payload
 *  with the `onUpdate` stamps laid over it.  `stampUpdate` drops the
 *  create-only fields from its result, so spreading it over `data` leaves them
 *  on their stored values; an aggregate with no update stamp writes `data`
 *  unchanged (`data` bare, the property shorthand). */
export function stampDocumentUpdateData(agg: EnrichedAggregateIR, row: string): string {
  return updateStampEntries(agg).length > 0
    ? `{ ...${row}, ...${stampUpdateCall(agg, row)} }`
    : row;
}

/** True when a document aggregate's update path stamps (`onUpdate` assignments). */
export function documentUpdateStamps(agg: EnrichedAggregateIR): boolean {
  return updateStampEntries(agg).length > 0;
}

/** The repository's import of `agg`'s stamp helpers, relative to
 *  `db/repositories/`.  `update: false` for a save path that only inserts. */
export function stampImportLine(agg: EnrichedAggregateIR, opts: { update: boolean }): string {
  const names = opts.update ? [stampInsertFn(agg), stampUpdateFn(agg)] : [stampInsertFn(agg)];
  return `import { ${names.join(", ")} } from "${NODE_MODULES.auditStamp}";`;
}

/** The `db/audit-stamp.ts` helper module: one `stampInsert<Agg>` /
 *  `stampUpdate<Agg>` pair per audited aggregate.  `stampInsert<Agg>` fills
 *  that aggregate's full create+update field set on a fresh row;
 *  `stampUpdate<Agg>` overlays only its update fields (dropping the create-only
 *  ones so they stay immutable).  Both no-op outside a request scope. */
export function renderAuditStampHelper(
  audited: EnrichedAggregateIR[],
  /** The system id as a TS literal of the principal id type. */
  systemId: string,
): string {
  const sections = audited.map((agg) => renderAggregateStamps(agg, systemId));
  const anyPrincipal = sections.some((s) => s.needsPrincipal);
  const anyGuard = sections.some((s) => s.needsForbidden);
  // Either branch reading the aggregate needs its instance type: the insert
  // branch runs the onCreate stamps and the update branch the onUpdate ones.
  const instanceTypes = audited.filter(
    (a) => stampReadsAggregate(a, "insert") || stampReadsAggregate(a, "update"),
  );
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot(obsModule("als")),
    anyPrincipal ? tsImportSlot(authModule("user-types")) : null,
    anyGuard ? `import { ForbiddenError } from "${NODE_MODULES.errors}";` : null,
    ...instanceTypes.map((a) => `import type { ${a.name} } from "${aggregateModule(a.name)}";`),
    ...sections.flatMap((s) => ["", ...s.body]),
    "",
  );
}

/** Why a tenant-owned insert with neither a principal nor a tenant fails. */
const TENANTLESS_WRITE_MESSAGE =
  "Forbidden: this write runs outside any request and tenant frame, so the row would carry no tenant. Run tenant work inside `with organizationContext.org = o.tenantId { … }`.";

function renderAggregateStamps(
  agg: EnrichedAggregateIR,
  systemId: string,
): {
  body: string[];
  needsPrincipal: boolean;
  needsForbidden: boolean;
} {
  const insert = insertStampEntries(agg);
  const update = updateStampEntries(agg);
  const updateFields = new Set(update.map((e) => e.field));
  // The create-only fields stampUpdate must strip so the `set` leaves them on
  // their on-disk values.
  const createOnly = insert.map((e) => e.field).filter((f) => !updateFields.has(f));

  // A claim-valued principal stamp (`tenantId := currentUser.tenantId`) needs
  // the FULL ambient principal in scope (`currentUser.<claim>`), not just the
  // actor id — bind it from the request context, and keep a principal-less
  // save (seed / system, or a bypassed anonymous path) unstamped, mirroring
  // the `if (!ctx) return row;` guard.
  const insertNeedsPrincipal = insert.some((e) => e.usesPrincipalClaim);
  const updateNeedsPrincipal = update.some((e) => e.usesPrincipalClaim);
  // With no principal, the claim-valued stamps are left out and the rest
  // still apply.
  const principalBinding = (entries: readonly StampEntry[], base: string, cast: string) => [
    `  const currentUser = (ctx?.currentUser ?? null) as ${TT.User} | null;`,
    `  if (!currentUser) return { ...${base}${entries
      .filter((e) => !e.usesPrincipalClaim)
      .map((e) => `, ${e.field}: ${e.valueExpr}`)
      .join("")} }${cast};`,
  ];
  const actorBinding = (entries: readonly StampEntry[]) =>
    entries.some((e) => e.valueExpr === "actorId")
      ? [`  const actorId = ctx?.actorId ?? ${systemId};`]
      : [];
  // A claim-valued stamp into a NOT NULL column must REFUSE a principal whose
  // claim is absent, rather than bind null and let the database raise an
  // opaque 500.  Emitted before the row is assembled: after it, the null is
  // already in the values and the guard is decoration.
  const insertGuards = requiredClaimStamps(agg, "create").flatMap((stamp) => [
    `  if (currentUser.${stamp.claim} == null${stamp.claimIsString ? ` || currentUser.${stamp.claim} === ""` : ""}) {`,
    `    throw new ${T.ForbiddenError}(${JSON.stringify(missingClaimMessage(stamp))});`,
    "  }",
  ]);
  // Each as a leading `, <field>: <value>` fragment so an empty set leaves the
  // spread (`{ ...row }`) clean — no dangling comma.
  const insertAssigns = insert.map((e) => `, ${e.field}: ${e.valueExpr}`).join("");
  const updateAssigns = update.map((e) => `, ${e.field}: ${e.valueExpr}`).join("");
  const stripBinding =
    createOnly.length > 0
      ? `const { ${createOnly.map((f) => `${f}: _${f}`).join(", ")}, ...rest } = row;`
      : `const rest = row;`;
  // The domain-instance parameter, present only when a stamp value on that
  // branch reads it — the save-site calls (`stampInsertCall` /
  // `stampUpdateCall`) pass it under the same condition.
  const instanceParam = (branch: StampBranch) =>
    stampReadsAggregate(agg, branch) ? `, ${INSTANCE}: ${agg.name}` : "";

  // A tenant-owned row inserted with no principal in scope (a body that runs
  // outside every request and tenant frame) and no tenant of its own is
  // refused: it would persist with an empty tenant, visible to no org.
  const tenant = scopeTenant(agg);
  const tenantlessGuard =
    tenant?.kind === "column"
      ? [
          `  if (!ctx?.currentUser && (row.${tenant.field} == null || row.${tenant.field} === "")) {`,
          `    throw new ${T.ForbiddenError}(${JSON.stringify(TENANTLESS_WRITE_MESSAGE)});`,
          "  }",
        ]
      : [];
  return {
    needsPrincipal: insertNeedsPrincipal || updateNeedsPrincipal,
    needsForbidden: insertGuards.length > 0 || tenantlessGuard.length > 0,
    body: [
      `// Stamp a freshly-inserted ${agg.name} row from the ambient request principal;`,
      "// a save with no user behind it is stamped by `causedBy`, else the system id.",
      `export function ${stampInsertFn(agg)}<T extends Record<string, unknown>>(row: T${instanceParam("insert")}): T {`,
      ...(tenantlessGuard.length > 0 || actorBinding(insert).length > 0 || insertNeedsPrincipal
        ? [`  const ctx = ${T.requestContext}();`]
        : []),
      ...tenantlessGuard,
      ...actorBinding(insert),
      ...(insertNeedsPrincipal ? principalBinding(insert, "row", "") : []),
      ...insertGuards,
      `  return { ...row${insertAssigns} };`,
      "}",
      "",
      `// Stamp an updated ${agg.name} row's mutable columns; the create-only columns`,
      "// are dropped from the result so the upsert's `set` leaves them immutable.",
      `export function ${stampUpdateFn(agg)}<T extends Record<string, unknown>>(row: T${instanceParam("update")}): Partial<T> {`,
      ...(actorBinding(update).length > 0 || updateNeedsPrincipal
        ? [`  const ctx = ${T.requestContext}();`]
        : []),
      ...actorBinding(update),
      `  ${stripBinding}`,
      ...(updateNeedsPrincipal
        ? principalBinding(update, "rest", " as unknown as Partial<T>")
        : []),
      `  return { ...rest${updateAssigns} } as unknown as Partial<T>;`,
      "}",
    ],
  };
}
