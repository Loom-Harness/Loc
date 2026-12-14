// Built-in capability prelude (typed-capabilities.md).
//
// Macros are delivered by *code* (registered in the macro registry at toolchain
// start), so any `.ddd` can use them with nothing declared.  A `capability` is
// delivered by *source* — the expander resolves a `with`/`implements` name
// against capability declarations it finds in the workspace AST.  To migrate a
// stdlib macro to a capability while keeping it available everywhere without the
// user hand-writing it, we ship a built-in "prelude": canonical capability
// declarations merged into the expander's per-document capability inventory (see
// `expander.ts`).  A user-declared capability of the same name wins (the prelude
// is a default, not an override).
//
// The capabilities are BUILT with the AST factories, not parsed from source, so
// their nodes — crucially their cross-references — match what a macro emits.  A
// factory reference carries no `$refNode`, so a `createdBy: User id` whose
// `User` isn't declared fails resolution *silently* (no diagnostic; lowering
// reads the `$refText`), unlike a parsed reference which would surface a "could
// not resolve" error.
//
// Pure-mixin only (fields + filter + stamp) — operations/structure stay macros.
// `auditable` collapses the former `auditable` (fields) + `audit` (stamps) macro
// pair into one co-located declaration.

import type { Capability, CapabilityMember, Expression } from "../language/generated/ast.js";
import { AUDIT_ENTRY_AGGREGATE } from "../util/builtin-type-names.js";
import { ACCESS_RECORD_FIELDS as F, PRINCIPAL_TYPE_NAME } from "../util/principal.js";
import { COMMAND_NAME, PRINCIPAL_COPY_MEMBER } from "../util/observe-ambient.js";
import { ROW_VERSION_FIELD } from "../util/row-version.js";
import { SNAPSHOT_FN, TYPE_NAME_FN } from "../util/snapshot-names.js";
import {
  binaryExpr,
  boolLit,
  callChain,
  callStmt,
  contextFilter,
  contextStamp,
  field,
  idRef,
  intLit,
  memberAccess,
  nameRef,
  not,
  observeDecl,
  primType,
  savePreconditionDecl,
  selfRef,
  thisRef,
} from "./api/index.js";
import { nowExpr } from "./api/ui-factories.js";

/** Assemble a `Capability` AST node from already-built members, wiring the
 * member `$container` triples (the factories wire each member's own subtree). */
function capability(name: string, members: CapabilityMember[]): Capability {
  // A hand-built AST node: the literal lacks the Langium-only container members.
  const cap = { $type: "Capability", name, members } as unknown as Capability;
  members.forEach((m, i) => {
    const mm = m as { $container?: unknown; $containerProperty?: string; $containerIndex?: number };
    mm.$container = cap;
    mm.$containerProperty = "members";
    mm.$containerIndex = i;
  });
  return cap;
}

/** `capability auditable { createdAt/updatedAt/createdBy/updatedBy (managed) +
 * onCreate/onUpdate stamps }` — the typed successor to the former
 * `auditable` (fields) + `audit` (stamps) macro pair. */
function buildAuditable(): Capability {
  return capability("auditable", [
    field("createdAt", primType("datetime"), { access: "managed" }),
    field("updatedAt", primType("datetime"), { access: "managed" }),
    field("createdBy", idRef(PRINCIPAL_TYPE_NAME), { access: "managed" }),
    field("updatedBy", idRef(PRINCIPAL_TYPE_NAME), { access: "managed" }),
    ...contextStamp({
      onCreate: [
        { field: "createdAt", value: nowExpr() },
        { field: "createdBy", value: nameRef("currentUser") },
        { field: "updatedAt", value: nowExpr() },
        { field: "updatedBy", value: nameRef("currentUser") },
      ],
      onUpdate: [
        { field: "updatedAt", value: nowExpr() },
        { field: "updatedBy", value: nameRef("currentUser") },
      ],
    }),
  ] as CapabilityMember[]);
}

/** `capability softDeletable { isDeleted (internal) + deletedAt? (managed) +
 * filter !this.isDeleted }` — state + query filter, co-located.  The
 * `softDelete()`/`restore()` OPERATIONS stay in the `softDelete` macro (a
 * capability is a pure mixin); compose them: `with softDeletable, softDelete`. */
function buildSoftDeletable(): Capability {
  return capability("softDeletable", [
    field("isDeleted", primType("bool"), { access: "internal" }),
    field("deletedAt", primType("datetime", { optional: true }), { access: "managed" }),
    contextFilter(not(memberAccess(thisRef(), "isDeleted"))),
  ] as CapabilityMember[]);
}

/** `capability tenantOwned { tenantId (internal) + onCreate stamp from the
 * operating org + filter this.tenantId == organizationContext.org }` — the
 * tenant-data marker.  Combines `auditable`'s principal-stamp shape with
 * `softDeletable`'s filter shape: every read is scoped to the org the request
 * operates in, every create is stamped with it, and `internal` keeps `tenantId`
 * out of client create/update inputs.  Rows carry `tenantId` only
 * (D-TENANCY-FLAT).
 *
 * Both sides anchor on `organizationContext.org` — the operating org: the
 * caller's home org (the `tenancy by user.<claim>` claim) unless the request's
 * `x-org-context` switch was admitted.  `currentUser` is never rewritten by a
 * switch, so a read of the claim itself still names the home org.
 *
 * A capability is a PRELUDE definition — built once at language-module init,
 * with no system in scope.  When the workspace declares no `tenancy by`, there
 * is no operating org to anchor on, and the expander rebinds both sides to
 * `currentUser.tenantId` (`resolveTenancyAnchor` in `src/macros/expander.ts`).
 *
 * The `tenantId` on the LEFT of the filter (and the stamp's target field) is
 * the ROW column this capability provides; it never changes. */
function buildTenantOwned(): Capability {
  return capability("tenantOwned", [
    field("tenantId", primType("string"), { access: "internal" }),
    ...contextStamp({
      onCreate: [{ field: "tenantId", value: memberAccess(nameRef("organizationContext"), "org") }],
    }),
    contextFilter(
      binaryExpr(
        memberAccess(thisRef(), "tenantId"),
        "==",
        memberAccess(nameRef("organizationContext"), "org"),
      ),
    ),
  ] as CapabilityMember[]);
}

/** `capability tenantRegistry { parent: Self id? }` — the
 * tenant-registry TREE capability.  The registry aggregate — the `of
 * <Registry>` target of `tenancy by user.<claim> of <Registry>` — carries
 * `implements tenantRegistry` to manage sub-tenants: `parent: Self id?` is a
 * self-FK to another registry row (`Self` resolves to the host aggregate at
 * expansion; null = top-level org).  The tree takes no part in data
 * visibility (D-TENANCY-FLAT).
 *
 * The registry is self-keyed (stance `"registry"`, never `tenantOwned`), so it
 * carries no `tenantId` column and receives no tenant stamp/filter — only the
 * derived self-scope read filter (enrichments.ts).  `tenantRegistry` is
 * verified structurally by the phase-⑦ tenancy checks (exactly one, on the
 * `of` target, only under a `tenancy by` system). */
function buildTenantRegistry(): Capability {
  return capability("tenantRegistry", [
    field("parent", selfRef({ optional: true })),
  ] as CapabilityMember[]);
}

/** `capability accessRecord { actor, reason, firstSeen, lastSeen, count }` — the
 * record of a switch of the operating org to an org outside the caller's own
 * top-level org.  One row per actor, reason and UTC day: a repeat switch the
 * same day for the same reason moves `lastSeen` and adds one to `count`.  The
 * switch gate writes the rows; every field is `managed`, so no client input
 * carries one.  The host is also `tenantOwned`, which makes the operating org the
 * row's tenant (`loom.access-record-not-tenant-owned` otherwise). */
function buildAccessRecord(): Capability {
  return capability("accessRecord", [
    field(F.actor, idRef(PRINCIPAL_TYPE_NAME), { access: "managed" }),
    field(F.reason, primType("string"), { access: "managed" }),
    field(F.firstSeen, primType("datetime"), { access: "managed" }),
    field(F.lastSeen, primType("datetime"), { access: "managed" }),
    field(F.count, primType("int"), { access: "managed", default: intLit(1) }),
    // The gate writes the rows by SQL; the stamp is what a row built through the
    // model gets, so the aggregate stays constructible.
    ...contextStamp({ onCreate: [{ field: F.actor, value: nameRef("currentUser") }] }),
  ] as CapabilityMember[]);
}

/** `capability versioned { rowVersion: int token = 1 }` — the
 * optimistic-concurrency marker (optimistic-concurrency.md).  ONE synthetic
 * field: `rowVersion: int` with `token` access (echoed by the client on update
 * as a precondition, dropped from create/update editable bodies, present on
 * every read — the wire-projection matrix already routes `token` this way).
 * The `= 1` default seeds new rows at 1 and, mirrored onto the derived
 * `row_version INTEGER NOT NULL DEFAULT 1` state-table column
 * (`migrations-builder.ts`), keeps the schema add non-destructive.  Enforcement
 * (guarded write + 409 on a counter mismatch) is per-backend, gated on
 * `aggregateIsVersioned` (`src/ir/util/versioned-capability.ts`).  The name is
 * `ROW_VERSION_FIELD` (`src/util/row-version.ts`), so `version` stays an
 * ordinary domain field name. */
/** The name of the one field `versioned` contributes — the optimistic-concurrency
 *  counter.  Exported so consumers that must recognise that field (the scaffold
 *  list/detail bodies hide it) key on the capability's own declaration. */
export const VERSIONED_TOKEN_FIELD = ROW_VERSION_FIELD;

function buildVersioned(): Capability {
  return capability("versioned", [
    field(VERSIONED_TOKEN_FIELD, primType("int"), { access: "token", default: intLit(1) }),
  ] as CapabilityMember[]);
}

/** `capability appendOnly { precondition onUpdate, onDelete false else Immutable }`
 * — rows are written once.  Plain source over the save-time precondition: the
 * plan reads the constant `false` as a fact (`refusesAlways`), so every Loom
 * write path that would reach it is a compile error, and a write Loom did not
 * author (an `extern` body) answers `Immutable` (409) at run time. */
function buildAppendOnly(): Capability {
  return capability("appendOnly", appendOnlyMembers() as CapabilityMember[]);
}

/** The members `appendOnly` contributes, built fresh: the save precondition
 * that refuses every update and delete.  A built-in aggregate that is
 * append-only carries these same members, so the plan reads one fact for both. */
export function appendOnlyMembers(): ReturnType<typeof savePreconditionDecl>[] {
  return [savePreconditionDecl(["onUpdate", "onDelete"], boolLit(false), "Immutable")];
}

/** `capability changeAudited` — every row change of its host, whichever
 * operation, handler, workflow or reactor wrote it, appends one `AuditEntry`
 * (kind `change`) in the write's transaction.  Three observers, one per join
 * point: a create records no `before`, a delete no `after`.  Only a command
 * with a caller is recorded (`command.isPublic`).
 *
 *   observe onCreate when command.isPublic {
 *     AuditEntry.create(kind: change, targetType: typeName(this), targetId: this.id,
 *       action: command.name, commandId: command.id,
 *       after: snapshot(this), actor: currentUser.copy, at: now())
 *   }
 *   observe onUpdate …  before: snapshot(persisted), after: snapshot(this) …
 *   observe onDelete …  before: snapshot(this) … */
function buildChangeAudited(): Capability {
  const command = (member: string) => memberAccess(nameRef(COMMAND_NAME), member);
  const observer = (
    event: "onCreate" | "onUpdate" | "onDelete",
    values: { before?: () => Expression; after?: () => Expression },
  ) =>
    observeDecl(
      [event],
      [
        callStmt(
          [AUDIT_ENTRY_AGGREGATE, "create"],
          [],
          [
            { name: "kind", value: nameRef("change") },
            { name: "targetType", value: callChain(TYPE_NAME_FN, [thisRef()]) },
            { name: "targetId", value: memberAccess(thisRef(), "id") },
            { name: "action", value: command("name") },
            { name: "commandId", value: command("id") },
            ...(values.before ? [{ name: "before", value: values.before() }] : []),
            ...(values.after ? [{ name: "after", value: values.after() }] : []),
            { name: "actor", value: memberAccess(nameRef("currentUser"), PRINCIPAL_COPY_MEMBER) },
            { name: "at", value: nowExpr() },
          ],
        ),
      ],
      command("isPublic"),
    );
  const snapshotOf = (row: () => Expression) => () => callChain(SNAPSHOT_FN, [row()]);
  return capability("changeAudited", [
    observer("onCreate", { after: snapshotOf(thisRef) }),
    observer("onUpdate", {
      before: snapshotOf(() => nameRef("persisted")),
      after: snapshotOf(thisRef),
    }),
    observer("onDelete", { before: snapshotOf(thisRef) }),
  ] as CapabilityMember[]);
}

let _cache: Map<string, Capability> | undefined;

/** The built-in capabilities, built once and cached for the process.  The
 * returned `Capability` nodes are never mutated — the expander deep-clones their
 * members into each implementing aggregate — so sharing one build across all
 * documents/builds is safe. */
export function builtinCapabilities(): Map<string, Capability> {
  if (!_cache) {
    _cache = new Map([
      ["auditable", buildAuditable()],
      ["softDeletable", buildSoftDeletable()],
      ["tenantOwned", buildTenantOwned()],
      ["tenantRegistry", buildTenantRegistry()],
      ["versioned", buildVersioned()],
      ["appendOnly", buildAppendOnly()],
      ["accessRecord", buildAccessRecord()],
      ["changeAudited", buildChangeAudited()],
    ]);
  }
  return _cache;
}
