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
// Each co-locates the fields it adds with the stamps and filters over them.

import type {
  Capability,
  CapabilityMember,
  Expression,
  TypeRef,
} from "../language/generated/ast.js";
import { AUDIT_ENTRY_AGGREGATE, SHAREABLE_CAPABILITY } from "../util/builtin-type-names.js";
import {
  COMMAND_NAME,
  PRINCIPAL_COPY_MEMBER,
  SERVED_NAME,
  type ServedMember,
} from "../util/observe-ambient.js";
import { PRINCIPAL_REF_MARK, PRINCIPAL_TYPE_NAME } from "../util/principal.js";
import { ROW_VERSION_FIELD } from "../util/row-version.js";
import { SNAPSHOT_FN, TYPE_NAME_FN } from "../util/snapshot-names.js";
import { TENANT_FIELD } from "../util/tenant-names.js";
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

/** `User id` naming the authentication principal, also in a context that
 *  declares an `aggregate User` (see {@link PRINCIPAL_REF_MARK}). */
function principalIdRef(): TypeRef {
  const ref = idRef(PRINCIPAL_TYPE_NAME);
  Object.assign(ref.base, { [PRINCIPAL_REF_MARK]: true });
  return ref;
}

/** `capability timestamped { createdAt/updatedAt (managed) + onCreate/onUpdate
 * stamps }` — when the row was written.  Needs no principal. */
function buildTimestamped(): Capability {
  return capability("timestamped", [
    field("createdAt", primType("datetime"), { access: "managed" }),
    field("updatedAt", primType("datetime"), { access: "managed" }),
    ...contextStamp({
      onCreate: [
        { field: "createdAt", value: nowExpr() },
        { field: "updatedAt", value: nowExpr() },
      ],
      onUpdate: [{ field: "updatedAt", value: nowExpr() }],
    }),
  ] as CapabilityMember[]);
}

/** `capability attributed { createdBy/updatedBy (managed) + onCreate/onUpdate
 * stamps }` — who wrote the row.  Needs a principal
 * (`loom.stamp-principal-without-auth`). */
function buildAttributed(): Capability {
  return capability("attributed", [
    field("createdBy", principalIdRef(), { access: "managed" }),
    field("updatedBy", principalIdRef(), { access: "managed" }),
    ...contextStamp({
      onCreate: [
        { field: "createdBy", value: nameRef("currentUser") },
        { field: "updatedBy", value: nameRef("currentUser") },
      ],
      onUpdate: [{ field: "updatedBy", value: nameRef("currentUser") }],
    }),
  ] as CapabilityMember[]);
}

/** `capability softDeletable { isDeleted (internal) + deletedAt? (managed) +
 * filter !this.isDeleted }` — state + query filter, co-located.  The
 * `softDelete()`/`restore()` OPERATIONS stay in the `softDelete` macro (a
 * capability is a pure mixin); compose them: `is softDeletable has softDelete`. */
function buildSoftDeletable(): Capability {
  return capability("softDeletable", [
    field("isDeleted", primType("bool"), { access: "internal" }),
    field("deletedAt", primType("datetime", { optional: true }), { access: "managed" }),
    contextFilter(not(memberAccess(thisRef(), "isDeleted"))),
  ] as CapabilityMember[]);
}

/** `capability tenantOwned { tenant (internal) + onCreate stamp from the
 * operating tenant + filter this.tenant == currentTenant }` — the
 * tenant-data marker.  Combines `attributed`'s principal-stamp shape with
 * `softDeletable`'s filter shape: every read is scoped to the tenant the request
 * operates in, every create is stamped with it, and `internal` keeps `tenant`
 * out of client create/update inputs.  Rows carry `tenant` only
 * (D-TENANCY-FLAT).  Its type is the id of the tenancy's registry, which the
 * expander writes (`completeTenantField`).
 *
 * Both sides anchor on `currentTenant` — the operating tenant: the
 * caller's home tenant (the `tenant: user.<claim>` claim) unless the request's
 * `x-tenant-context` switch was admitted.  `currentUser` is never rewritten by a
 * switch, so a read of the claim itself still names the home tenant.
 *
 * A capability is a PRELUDE definition — built once at language-module init,
 * with no system in scope.  When the workspace declares no tenancy, there
 * is no operating tenant to anchor on, and the expander rebinds both sides to
 * `currentUser.tenantId` (`resolveTenancyAnchor` in `src/macros/expander.ts`).
 *
 * The `tenant` on the LEFT of the filter (and the stamp's target field) is
 * the ROW column this capability provides; it never changes. */
function buildTenantOwned(): Capability {
  return capability("tenantOwned", [
    field(TENANT_FIELD, primType("string"), { access: "internal" }),
    ...contextStamp({
      onCreate: [{ field: TENANT_FIELD, value: nameRef("currentTenant") }],
    }),
    contextFilter(
      binaryExpr(memberAccess(thisRef(), TENANT_FIELD), "==", nameRef("currentTenant")),
    ),
  ] as CapabilityMember[]);
}

/** `capability tenantRegistry { }` — the tenant-registry marker.  The registry
 * aggregate — the `<Registry>` of `tenancy using <Registry>` — carries `is tenantRegistry`.  The registry is flat: it
 * provides no field and no hierarchy, and cross-tenant reach comes only from a
 * membership, a share record or the registry rule (D-TENANCY-FLAT).
 *
 * The registry is self-keyed (stance `"registry"`, never `tenantOwned`), so it
 * carries no `tenant` column and receives no tenant stamp/filter — only the
 * derived self-scope read filter (enrichments.ts).  `tenantRegistry` is
 * verified structurally by the phase-⑦ tenancy checks (exactly one, on the
 * `of` target, only under a system with a tenancy). */
function buildTenantRegistry(): Capability {
  return capability("tenantRegistry", [] as CapabilityMember[]);
}

/** `capability shareable { }` — a tenant's row can be shared with a person, or
 * with a partner tenant.  `has sharing` writes it on its host beside the share
 * aggregate it emits (`macros/stdlib/sharing/`), and the capability is what the
 * share gate (`allow share on X`) and the target table read, so an unfolded
 * share surface keeps its gate. */
function buildShareable(): Capability {
  return capability(SHAREABLE_CAPABILITY, [] as CapabilityMember[]);
}

/** `capability optimisticallyConcurrent { rowVersion: int token = 1 }` — the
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
/** The name of the one field `optimisticallyConcurrent` contributes — the optimistic-concurrency
 *  counter.  Exported so consumers that must recognise that field (the scaffold
 *  list/detail bodies hide it) key on the capability's own declaration. */
export const VERSIONED_TOKEN_FIELD = ROW_VERSION_FIELD;

function buildOptimisticallyConcurrent(): Capability {
  return capability("optimisticallyConcurrent", [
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

/** One read observer appending an `AuditEntry` of `kind` for the row served. */
function servedObserver(event: "onRead" | "onDisclose", kind: string): CapabilityMember {
  const served = (member: ServedMember) => memberAccess(nameRef(SERVED_NAME), member);
  const command = (member: string) => memberAccess(nameRef(COMMAND_NAME), member);
  return observeDecl(
    [event],
    [
      callStmt(
        [AUDIT_ENTRY_AGGREGATE, "create"],
        [],
        [
          { name: "kind", value: nameRef(kind) },
          { name: "targetType", value: served("shape") },
          { name: "targetId", value: served("id") },
          { name: "action", value: command("name") },
          { name: "commandId", value: command("id") },
          { name: "fields", value: served("fields") },
          ...(event === "onDisclose"
            ? [
                { name: "subjectType", value: served("subjectType") },
                { name: "subjectId", value: served("subjectId") },
              ]
            : []),
          { name: "actor", value: memberAccess(nameRef("currentUser"), PRINCIPAL_COPY_MEMBER) },
          { name: "at", value: nowExpr() },
        ],
      ),
    ],
  ) as CapabilityMember;
}

/** `capability disclosureAudited` — every `sensitive(…)` value an answer serves
 * in clear appends one `AuditEntry` (kind `disclosure`) per row and data
 * subject, before the answer is sent.
 *
 *   observe onDisclose {
 *     AuditEntry.create(kind: disclosure, targetType: served.shape, targetId: served.id,
 *       action: command.name, commandId: command.id, fields: served.fields,
 *       subjectType: served.subjectType, subjectId: served.subjectId,
 *       actor: currentUser.copy, at: now())
 *   } */
function buildDisclosureAudited(): Capability {
  return capability("disclosureAudited", [servedObserver("onDisclose", "disclosure")]);
}

/** `capability readAudited` — every row an answer serves appends one
 * `AuditEntry` (kind `read`), and what `disclosureAudited` records besides: a
 * `read` entry says who saw the row, a `disclosure` one whose data was shown. */
function buildReadAudited(): Capability {
  return capability("readAudited", [
    servedObserver("onRead", "read"),
    servedObserver("onDisclose", "disclosure"),
  ]);
}

let _cache: Map<string, Capability> | undefined;

/** The built-in capabilities, built once and cached for the process.  The
 * returned `Capability` nodes are never mutated — the expander deep-clones their
 * members into each implementing aggregate — so sharing one build across all
 * documents/builds is safe. */
export function builtinCapabilities(): Map<string, Capability> {
  if (!_cache) {
    _cache = new Map([
      ["timestamped", buildTimestamped()],
      ["attributed", buildAttributed()],
      ["softDeletable", buildSoftDeletable()],
      ["tenantOwned", buildTenantOwned()],
      ["tenantRegistry", buildTenantRegistry()],
      [SHAREABLE_CAPABILITY, buildShareable()],
      ["optimisticallyConcurrent", buildOptimisticallyConcurrent()],
      ["appendOnly", buildAppendOnly()],
      ["changeAudited", buildChangeAudited()],
      ["disclosureAudited", buildDisclosureAudited()],
      ["readAudited", buildReadAudited()],
    ]);
  }
  return _cache;
}
