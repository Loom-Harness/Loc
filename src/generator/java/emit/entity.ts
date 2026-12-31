import { isTenantScopedStream, STREAM_TENANT_METADATA } from "../../../ir/enrich/stream-tenancy.js";
import {
  createInputFields,
  createOmissionValue,
  forCreateInput,
  hasCreate,
  isRequiredCreateInput,
} from "../../../ir/enrich/wire-projection.js";
import type {
  ContextStampIR,
  EnrichedAggregateIR,
  EnrichedEntityPartIR,
  ExprIR,
  FieldIR,
  StmtIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { disallowedDetail } from "../../../ir/util/denial-detail.js";
import { readsRepository } from "../../../ir/util/in-app-exists.js";
import {
  createBodyParams,
  createBodyStatements,
  operationBody,
  operationBodyUsesCurrentUser,
} from "../../../ir/util/op-gates.js";
import { missingClaimMessage, requiredClaimStamps } from "../../../ir/util/principal-stamp.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import type { ServerInitSeed } from "../../../ir/util/server-init-seed.js";
import { aggregateIsVersioned } from "../../../ir/util/versioned-capability.js";
import { walkExprDeep, walkStmtExprsDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst, snake } from "../../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { isServerSourcedDefault } from "../../_frontend/server-default.js";
import { HOOK_CONTRACT_NOTE } from "../../_hatch-note.js";
import { domainFloorCode, domainFloorPointer } from "../../_i18n/domain-floor.js";
import { floorRuleText } from "../../_i18n/rule-text.js";
import { javaProjectRef, javaRef } from "../../_imports/java.js";
import type { UnionMember } from "../../_payload/union-wire.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import type { SourceMapSubRegion } from "../../_trace/sourcemap.js";
import { constructionSeededFields, serverSeededFields } from "../../construction-default.js";
import type { RestrictionHost } from "../capability-filter.js";
import { javaInstantTruncate } from "../codec-spelling.js";
import { javaEventRef, javaIdRef } from "../java-symbols.js";
import { authPkg, kernelPkg, projectTypesImport } from "../layout.js";
import {
  buildJavaRegexFields,
  collectJavaRegexLiterals,
  type JavaRenderContext,
  renderJavaExpr,
  renderJavaType,
  withLambdaScope,
} from "../render-expr.js";
import { principalBindExpr } from "../render-jpql.js";
import type { FilterParam } from "../render-sql-restriction.js";
import {
  declarationSubRegion,
  renderJavaStatementChunks,
  renderJavaStatements,
  statementSubRegions,
} from "../render-stmt.js";
import { hbIdent } from "../sql-ident.js";
import { javaRuleParamsTail } from "../wire-policy-java.js";
import {
  jpaClassAnnotations,
  jpaContainmentAnnotations,
  jpaFieldAnnotations,
  jpaIdAnnotations,
  jpaParentIdAnnotations,
  jpaSingleContainmentAnnotations,
  jpaSingleContainmentParentAnnotations,
} from "./jpa-annotations.js";

/** A `jakarta.persistence` type, spelled simple-named with its single-type
 *  import. */
const JPA = (name: string): string => javaRef("jakarta.persistence", name);
const ARRAY_LIST = javaRef("java.util", "ArrayList");
const JDBC_TYPE_CODE = javaRef("org.hibernate.annotations", "JdbcTypeCode");
const SQL_TYPES = javaRef("org.hibernate.type", "SqlTypes");
const SQL_RESTRICTION = javaRef("org.hibernate.annotations", "SQLRestriction");
const FILTER = javaRef("org.hibernate.annotations", "Filter");
const FILTER_DEF = javaRef("org.hibernate.annotations", "FilterDef");
const PARAM_DEF = javaRef("org.hibernate.annotations", "ParamDef");
const AUDITING_ENTITY_LISTENER = javaRef(
  "org.springframework.data.jpa.domain.support",
  "AuditingEntityListener",
);

/** True when an expression tree contains a domain-service member call
 *  (`Pricing.quote(...)` → a `call` with `callKind: "domain-service"`).
 *  Drives the `domain.services.*` import on the calling entity.
 *
 *  Rides `walkExprDeep` (M-T6.50 class, wave-2 packet 2.3): the hand-rolled
 *  switch this replaced had no arm for `list` / `convert` / `match` /
 *  `duration` / `i18nFormat` / `authz-filter`, and a block-body lambda's
 *  statements were never reached (`exprCallsDomainService(e.body)` on an
 *  `undefined` body) — so a domain-service call nested in any of those never
 *  triggered the `domain.services.*` import, and the generated entity fails
 *  to compile (unresolved symbol) the moment such a call is written. */
function exprCallsDomainService(e: ExprIR | undefined): boolean {
  if (!e) return false;
  let found = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "call" && x.callKind === "domain-service") found = true;
  });
  return found;
}

/** True when any statement in a body invokes a domain service.
 *
 *  Rides `walkStmtExprsDeep` (M-T6.50 class, wave-2 packet 2.3): the switch
 *  this replaced had no `variant-match` arm, so a domain-service call nested
 *  in an arm/else body was silently invisible to the import collector. */
function stmtCallsDomainService(s: StmtIR): boolean {
  let found = false;
  walkStmtExprsDeep(s, (e) => {
    if (e.kind === "call" && e.callKind === "domain-service") found = true;
  });
  return found;
}

// ---------------------------------------------------------------------------
// Aggregate root + entity-part class emission for Java.
//
// Shape: a plain (non-final — Hibernate proxies) class with
// package-private fields, record-style public accessors (`name()`),
// a package-private no-arg constructor (JPA hydrates reflectively — no
// `State` class is needed, unlike .NET), a public `create(...)` factory
// gated on constructibility, `pullEvents()` drainage on roots, and a
// `_of(parentId, …fields)` positional factory on parts (the target
// of the renderer's `new <Part>` arm).  Mutation happens through fields
// (operations are methods ON the class; the aggregate writes through its
// containments because parts share its package).
//
// Collection fields are non-final (Hibernate replaces them on load) but
// initialised inline; `_domainEvents` is `transient` so JPA ignores it
// without annotations.
// ---------------------------------------------------------------------------

/** Abstract-base info for a concrete subtype (`extends`).  Mirrors the
 *  dotnet SuperTypeInfo: `sharesIdentity` marks TPH (the concrete
 *  inherits the base's `<Base>Id`); TPC concretes keep their own id. */
export interface JavaSuperTypeInfo {
  readonly name: string;
  readonly fieldNames: ReadonlySet<string>;
  readonly derivedNames?: ReadonlySet<string>;
  readonly sharesIdentity?: boolean;
  /** Package the base class lives in — imported when it differs from the
   *  concrete's package (each aggregate has its own feature package; base
   *  fields are `protected` for exactly this). */
  readonly pkg?: string;
}

/** One operation body's exact emitted text plus its per-statement
 *  sub-regions — surfaced by `renderJavaEntity` (when `opFragments` is
 *  passed via `JavaEntityOptions`) to the caller that owns the recorder and
 *  the final file content (`src/generator/java/index.ts`), which anchors it
 *  via `SourceMapRecorder.fragment`.  Covers only the REGULAR (non-extern)
 *  operation-body path — see the call site in `renderJavaEntity` below. */
export interface OpFragment {
  fragmentText: string;
  subRegions: SourceMapSubRegion[];
}

export interface JavaEntityOptions {
  emitTrace?: boolean;
  superType?: JavaSuperTypeInfo;
  operationReturnUnions?: Map<string, { name: string; members: UnionMember[] }>;
  /** Event name → declared field order (from the context's EventIR) —
   *  threaded into the statement renderer so `emit` constructs records
   *  positionally in declaration order. */
  eventFields?: Map<string, readonly string[]>;
  /** DOCUMENT aggregates only.  A `shape: document` root is a plain POJO —
   *  `persistence` is undefined, so the JPA `@PrePersist` claim-stamp hook
   *  below never emitted and the `tenantOwned` onCreate stamps never ran: the
   *  row was written with an EMPTY tenantId and became invisible to every
   *  principal including its creator.  With this set the SAME hook bodies emit
   *  as PLAIN methods (no JPA annotations — there is no persistence context to
   *  fire them), and the service's create/update path calls them explicitly,
   *  the way python's `_stamp_on_create` is called by its route.
   *  NOT set for event-sourced roots: their stamps are gated upstream. */
  documentClaimStamps?: boolean;
  /** A `shape: document` ROOT (M-T6.95).  Its JdbcTemplate store guards the
   *  upsert on the loaded `version` and reflects the bumped counter back onto
   *  the instance through `_applyVersion`, exactly as the relational
   *  repository does — so the mutator is emitted although `persistence` is
   *  undefined. */
  documentRoot?: boolean;
  /** JPA mapping inputs — when present the class is annotated against
   *  the Flyway-owned schema (`schemaFromModule` naming).  The
   *  orchestrator always passes it; absent only in focused unit tests. */
  persistence?: {
    /** This entity's table — `plural(snake(name))`. */
    tableName: string;
    schema?: string;
    /** Parts: the parent-FK column (`<snake(owner)>_id`). */
    parentFkColumn?: string;
    /** Parts: the DIRECT parent entity's name (the aggregate root for a
     *  root-level part, the sibling part for a nested one).  Types the
     *  read-only `parentId` mirror + the collection `_create` factory's
     *  parent-id arg.  Defaults to the root name, so root-level output is
     *  unchanged. */
    parentEntityName?: string;
    /** The aggregate that physically owns the parent table (differs from
     *  the root name for TPH concretes) — names containment FK columns. */
    containmentOwnerName?: string;
    /** Parts that are the target of a *single* containment: the declaring
     *  entity class (the root, or a sibling part for a nested single).  The
     *  part then carries the hidden owning `_parent` @OneToOne (JPA has no
     *  unidirectional one-to-one with the FK on the part table) and its
     *  `_create` factory takes the parent entity instead of the parent id. */
    oneToOneParentOf?: string;
    /** `shape: embedded`: containments + reference collections fold
     *  into jsonb columns (no part / join tables); the Hibernate JSON
     *  FormatMapper handles the package-private-field part classes. */
    embedded?: boolean;
    voLookup: ReadonlyMap<string, readonly FieldIR[]>;
    /** M-T6.36 — enums whose java constants are mangled; their columns map
     *  through the generated `<Enum>.Codec` converter. */
    mangledEnums?: ReadonlySet<string>;
  };
  /** The static restrictions this entity declares — `@SQLRestriction` plus
   *  the bypassable named filters (capability-filter.ts `restrictionHostFor`).
   *  Absent → none. */
  restrictionHost?: RestrictionHost;
  /** `${ctx.name}.${agg.name}` — construct-id prefix for this aggregate's
   *  own operation bodies (source-map).  Only consulted when
   *  `opFragments` is also passed; entity parts never carry operations, so
   *  neither is ever needed for a part render call. */
  construct?: string;
  /** Collector for per-statement sub-regions across this entity's REGULAR
   *  (non-extern) operation bodies — allocated by the caller only when a
   *  `SourceMapRecorder` is threaded in (zero cost otherwise). */
  opFragments?: OpFragment[];
}

/** The lifecycle events each stamped field is written by. */
function stampEventsByField(agg: {
  contextStamps?: ContextStampIR[];
}): Map<string, { create: boolean; update: boolean }> {
  const out = new Map<string, { create: boolean; update: boolean }>();
  for (const rule of agg.contextStamps ?? []) {
    for (const a of rule.assignments) {
      const e = out.get(a.field) ?? { create: false, update: false };
      e[rule.event] = true;
      out.set(a.field, e);
    }
  }
  return out;
}

/** The Spring Data auditing annotation a stamp value can ride, or `null` when
 *  the value needs an explicit lifecycle hook.  Only the two values Spring's
 *  AuditingEntityListener actually produces qualify: a bare `now()` (its clock →
 *  @CreatedDate/@LastModifiedDate) and a bare `currentUser` (the
 *  AuditorAware<UUID> actor → @CreatedBy/@LastModifiedBy).  Anything else — a
 *  claim read (`currentUser.tenantId`), or a computed value such as
 *  `now() + hours(slaHours())` — would be silently replaced by the listener's
 *  value, so it is evaluated in `_stampOnCreate` / `_stampOnUpdate` instead.
 *
 *  The listener's @LastModified* annotations fire on insert too, so an
 *  `onUpdate` value rides them only when the field also has an `onCreate`
 *  stamp; an `onUpdate`-only field is evaluated in `_stampOnUpdate`. */
function auditAnnotationOf(
  value: ExprIR,
  event: "create" | "update",
  fieldEvents: { create: boolean },
): string | null {
  if (event === "update" && !fieldEvents.create) return null;
  const createEvent = event === "create";
  if (value.kind === "literal" && value.lit === "now") {
    return createEvent ? "CreatedDate" : "LastModifiedDate";
  }
  if (value.kind === "ref" && value.refKind === "current-user") {
    return createEvent ? "CreatedBy" : "LastModifiedBy";
  }
  return null;
}

/** The stamps for one lifecycle event that are evaluated in an explicit
 *  `_stampOnCreate()` / `_stampOnUpdate()` hook rather than by a Spring auditing
 *  annotation ({@link auditAnnotationOf}): claim-valued principal stamps
 *  (`tenantId := currentUser.tenantId`) and computed values
 *  (`dueAt := now() + hours(slaHours())`).
 *
 *  THE SINGLE SOURCE both halves of the document-stamp contract read: this file
 *  emits `_stampOnCreate()` / `_stampOnUpdate()` when it returns non-empty, and
 *  `service.ts` emits the call when it does.  Computing that predicate twice is
 *  how the two halves drift apart (experience_gathered.md §89) — a method with
 *  no caller stamps nothing, a caller with no method does not compile. */
export function hookStampsFor(
  agg: { contextStamps?: ContextStampIR[] },
  event: "create" | "update",
): { field: string; value: ExprIR }[] {
  const byField = stampEventsByField(agg);
  return (agg.contextStamps ?? [])
    .filter((r) => r.event === event)
    .flatMap((r) => r.assignments)
    .filter((a) => auditAnnotationOf(a.value, event, byField.get(a.field)!) === null)
    .map((a) => ({ field: a.field, value: a.value }));
}

/** The field of a part that holds its parent's id: `orderId` on an order line.
 *  `parentId` where the part declares a member of that name, and in a part
 *  stored inside its parent's JSON (`parent` undefined), whose keys are
 *  persisted. */
function parentIdField(
  entity: EnrichedAggregateIR | EnrichedEntityPartIR,
  parent: string | undefined,
): string {
  if (parent === undefined) return "parentId";
  const name = `${lowerFirst(parent)}Id`;
  const declared = [entity.fields, entity.contains, entity.derived, entity.functions].some((ms) =>
    ms.some((m) => m.name === name),
  );
  return declared ? "parentId" : name;
}

export function renderJavaEntity(
  entity: EnrichedAggregateIR | EnrichedEntityPartIR,
  isRoot: boolean,
  basePkg: string,
  /** Package this file lives in — resolved by the layout adapter. */
  pkg: string,
  rootName: string,
  options: JavaEntityOptions = {},
): string {
  const isAgg = (e: typeof entity): e is EnrichedAggregateIR => !("parentName" in e);
  const emitTrace = !!options.emitTrace;
  const superType = options.superType;
  const idClass = javaProjectRef(
    superType?.sharesIdentity ? `${superType.name}Id` : `${entity.name}Id`,
  );
  const operations = isAgg(entity) ? entity.operations : [];
  const createInputFieldList = isAgg(entity) ? createInputFields(entity) : [];
  // The declared value an omittable create input takes when the caller passes
  // null, or undefined when the caller must supply it.  Server-sourced defaults
  // (`now()`, `currentUser.*`) keep their existing path.
  const javaFactoryDefault = (f: FieldIR): string | undefined => {
    if (isRequiredCreateInput(f)) return undefined;
    const omission = createOmissionValue(f);
    if (omission.kind === "default") {
      if (isServerSourcedDefault(omission.expr)) return undefined;
      const rendered = renderJavaExpr(omission.expr, renderCtx);
      // A LIST-LITERAL default (`tags: string[] = []`) renders `List.of(…)`,
      // which is IMMUTABLE — the very pitfall the `empty-collection` arm below
      // avoids.  A later `tags += t` in the same unit of work (an op right
      // after create, a domain `test` body) is `.add(t)` on it →
      // UnsupportedOperationException.  Copy into a mutable list.
      if (omission.expr.kind === "list") {
        return `new ${ARRAY_LIST}<>(${rendered})`;
      }
      return rendered;
    }
    if (omission.kind === "false") return "false";
    // A non-nullable collection materializes as an empty MUTABLE list.
    // `List.of()` would be shorter but is immutable, and Hibernate manages
    // these fields after construction — an `@ElementCollection` it tries to
    // add into would throw `UnsupportedOperationException` at flush.
    if (omission.kind === "empty-collection") return `new ${ARRAY_LIST}<>()`;
    return undefined; // plain optional — already nullable
  };
  const eventSourced = isAgg(entity) && entity.persistedAs === "eventLog";
  const appliers = isAgg(entity) ? (entity.appliers ?? []) : [];
  const esCreate = isAgg(entity) ? entity.creates?.[0] : undefined;
  const hasExtern = operations.some((o) => o.extern);

  // Hoist `string.matches("…")` regex literals (invariants / derived / pure
  // expr-functions — the per-create/update hot path) into reusable
  // `private static final Pattern` fields instead of recompiling on every
  // evaluation.  Statement-body matches keep the inline-compile default.
  const regexLiterals = new Set<string>();
  for (const inv of entity.invariants) {
    collectJavaRegexLiterals(inv.expr, regexLiterals);
    if (inv.guard) collectJavaRegexLiterals(inv.guard, regexLiterals);
  }
  for (const d of entity.derived) collectJavaRegexLiterals(d.expr, regexLiterals);
  for (const fn of entity.functions) {
    if ("expr" in fn.body) collectJavaRegexLiterals(fn.body.expr, regexLiterals);
  }
  // The `when` gate is a pure predicate evaluated on every call of the
  // operation — same hot path as an invariant, so it hoists too.
  for (const op of operations) {
    if (op.when) collectJavaRegexLiterals(op.when, regexLiterals);
  }
  const regex = buildJavaRegexFields(regexLiterals);

  const renderCtx: JavaRenderContext = {
    thisName: "this",
    agg: isAgg(entity) ? entity : undefined,
    eventFields: options.eventFields,
    regexFields: regex.fields,
  };
  const userType = javaRef(authPkg(basePkg), "User");
  const currentUserAccessor = javaRef(authPkg(basePkg), "CurrentUserAccessor");
  // A body that calls a domain service (`Pricing.quote(...)`) needs the
  // `domain.services.*` import so the generated static class resolves.
  const callsDomainService =
    operations.some((op) => op.statements.some(stmtCallsDomainService)) ||
    appliers.some((ap) => ap.statements.some(stmtCallsDomainService)) ||
    (esCreate ? esCreate.statements.some(stmtCallsDomainService) : false) ||
    entity.derived.some((d) => exprCallsDomainService(d.expr)) ||
    entity.functions.some((fn) =>
      "expr" in fn.body
        ? exprCallsDomainService(fn.body.expr)
        : fn.body.stmts.some(stmtCallsDomainService),
    ) ||
    entity.invariants.some(
      (inv) => exprCallsDomainService(inv.expr) || exprCallsDomainService(inv.guard),
    );

  // --- lifecycle-stamp auditing (audit / softDelete capability stamps) --------
  // `contextStamps` (from `stamp onCreate`/`onUpdate`, hand-written or
  // macro-emitted by `with auditable`) drive idiomatic Spring Data JPA
  // auditing rather than a service-called stamp method: each stamped field is
  // annotated so the AuditingEntityListener fills it at persist/flush time —
  // a `now()`-valued stamp → @CreatedDate/@LastModifiedDate (the framework
  // clock); a `currentUser`-valued stamp → @CreatedBy/@LastModifiedBy (the
  // AuditorAware<UUID> bean).  create-event fields are `updatable = false`
  // (set once, on INSERT).  Event-sourced aggregates and principal stamps
  // without auth are gated upstream (loom.stamp-principal-without-auth).  See §5b of
  // https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/capability-stamp-dedup-simulation.md.
  // A CLAIM-valued principal stamp (`tenantId := currentUser.tenantId`) cannot
  // ride @CreatedBy/@LastModifiedBy — the AuditorAware<UUID> bean injects the
  // actor ID, not the claim (a String claim column would get the actor guid,
  // and the tenancy read filter would never match a stamped row).  Those
  // assignments are triaged out of the annotation path into explicit
  // @PrePersist/@PreUpdate lifecycle hooks reading the ambient principal off
  // CurrentUserAccessor (the same holder the repository's SpEL principal
  // filter resolves through), null-safe so a non-request (seed / system) save
  // stays unstamped.  Bare `currentUser` keeps the annotation path unchanged.
  // A COMPUTED stamp value (`dueAt := now() + hours(slaHours())`) cannot ride
  // @CreatedDate either — the listener would overwrite it with the bare clock —
  // so it joins the same hooks, evaluated against `this` (the entity being
  // persisted) and independent of the principal.
  // A column is `updatable = false` only when no `onUpdate` stamp writes it.
  const auditAnnotationFor = new Map<string, { annotation: string; updatable: boolean }>();
  const claimStampColumnFor = new Map<string, { updatable: boolean }>();
  const claimStamps: { field: string; value: ExprIR; event: "create" | "update" }[] = [];
  if (isRoot && isAgg(entity)) {
    const fieldEvents = stampEventsByField(entity);
    for (const rule of entity.contextStamps ?? []) {
      for (const a of rule.assignments) {
        const events = fieldEvents.get(a.field)!;
        const annotation = auditAnnotationOf(a.value, rule.event, events);
        if (annotation === null) {
          claimStampColumnFor.set(a.field, { updatable: events.update });
          claimStamps.push({ field: a.field, value: a.value, event: rule.event });
          continue;
        }
        auditAnnotationFor.set(a.field, { annotation, updatable: events.update });
      }
    }
  }
  const isAuditable = auditAnnotationFor.size > 0;

  // The local a factory builds its new instance in.
  const instance = `__${lowerFirst(entity.name)}`;

  // --- fields --------------------------------------------------------------
  const persistence = options.persistence;
  const parentId = parentIdField(entity, persistence && (persistence.parentEntityName ?? rootName));
  const fieldLines: string[] = [];
  // Hoisted regex patterns first (static finals, compiled once).
  for (const d of regex.decls) fieldLines.push(`    ${d}`);
  if (!superType?.sharesIdentity) {
    if (persistence) fieldLines.push(...jpaIdAnnotations());
    fieldLines.push(`    ${idClass} id;`);
  }
  if (!isRoot) {
    if (persistence?.oneToOneParentOf && persistence.parentFkColumn) {
      fieldLines.push(...jpaSingleContainmentParentAnnotations(persistence.parentFkColumn));
      fieldLines.push(`    ${javaProjectRef(persistence.oneToOneParentOf)} _parent;`);
    }
    if (persistence?.parentFkColumn) {
      fieldLines.push(...jpaParentIdAnnotations(persistence.parentFkColumn));
    }
    fieldLines.push(`    ${javaIdRef(persistence?.parentEntityName ?? rootName)} ${parentId};`);
  }
  for (const f of entity.fields) {
    if (superType?.fieldNames.has(f.name)) continue;
    const audit = auditAnnotationFor.get(f.name);
    if (audit) {
      // Spring Data auditing field: the @Created*/@LastModified* annotation
      // drives the value; the @Column keeps the explicit snake_case binding
      // against the Flyway-owned schema (`updatable = false` on create-event
      // columns, which are set once on INSERT).
      fieldLines.push(`    @${javaRef("org.springframework.data.annotation", audit.annotation)}`);
      if (persistence) {
        fieldLines.push(
          `    @${JPA("Column")}(name = "${hbIdent(snake(f.name))}"${audit.updatable ? "" : ", updatable = false"})`,
        );
      }
      fieldLines.push(`    ${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)};`);
      continue;
    }
    const claimColumn = claimStampColumnFor.get(f.name);
    if (claimColumn) {
      // Claim-stamped field: filled by the @PrePersist/@PreUpdate hook (no
      // Spring auditing annotation); the @Column keeps the explicit snake_case
      // binding (`updatable = false` on create-event columns, set once on
      // INSERT — same column semantics as the annotation path).
      if (persistence) {
        fieldLines.push(
          `    @${JPA("Column")}(name = "${hbIdent(snake(f.name))}"${claimColumn.updatable ? "" : ", updatable = false"})`,
        );
      }
      fieldLines.push(`    ${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)};`);
      continue;
    }
    // Optimistic concurrency (`versioned`): the synthetic `version` token field
    // maps as a PLAIN column — deliberately NOT JPA `@Version` (RS-20).  JPA's
    // `@Version` counts ROW DIRTINESS: Hibernate bumps it only when the ROOT
    // entity's own state changed, so a command confined to a `contains` child
    // never bumped it, an idempotent re-assignment never bumped it, and a create
    // that also wrote a value-object collection bumped it twice.  The capability
    // declares a COMMAND counter (`token version: int = 1`, +1 per persisted
    // mutation — see ir/util/versioned-capability.ts), which is what the other
    // four backends emit, so the counter is driven explicitly from the
    // repository save (guarded `where version = :expected`) instead.
    if (persistence) fieldLines.push(...jpaFieldAnnotations(f, entity, persistence));
    if (isRefCollectionType(f.type)) {
      fieldLines.push(
        `    ${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)} = new ${ARRAY_LIST}<>();`,
      );
    } else {
      fieldLines.push(`    ${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)};`);
    }
  }
  for (const c of entity.contains) {
    // `shape: embedded`: the containment folds into a jsonb column —
    // the parts serialize inline (no part table, no relation).
    if (persistence?.embedded) {
      fieldLines.push(
        `    @${JDBC_TYPE_CODE}(${SQL_TYPES}.JSON)`,
        `    @${JPA("Column")}(name = "${hbIdent(snake(c.name))}", nullable = false)`,
      );
      fieldLines.push(
        c.collection
          ? `    List<${javaProjectRef(c.partName)}> ${DOMAIN_NAMES.java.binding(c.name)} = new ${ARRAY_LIST}<>();`
          : `    ${javaProjectRef(c.partName)} ${DOMAIN_NAMES.java.binding(c.name)};`,
      );
      continue;
    }
    if (c.collection) {
      if (persistence) {
        fieldLines.push(
          ...jpaContainmentAnnotations(persistence.containmentOwnerName ?? entity.name),
        );
      }
      fieldLines.push(
        `    List<${javaProjectRef(c.partName)}> ${DOMAIN_NAMES.java.binding(c.name)} = new ${ARRAY_LIST}<>();`,
      );
    } else {
      // Inverse side of the part's hidden owning `_parent` @OneToOne — emitted
      // for the declaring entity whether it's the root or a sibling part (a
      // nested part's owning side FKs to this entity's table via `directParentOf`).
      if (persistence) fieldLines.push(...jpaSingleContainmentAnnotations());
      fieldLines.push(`    ${javaProjectRef(c.partName)} ${DOMAIN_NAMES.java.binding(c.name)};`);
    }
  }
  // Provenance runtime (provenance.md): each `provenanced` ROOT field carries a
  // co-located `<field>Provenance` lineage field (persisted on the row via a
  // jsonb column — Hibernate's JSON FormatMapper) holding the lineage of its
  // current value; `_lineages` buffers every write's lineage for the
  // repository to drain into provenance_records inside the save transaction.
  // Root-only — operations (the write sites) live on the root; a containment
  // write-through carries no co-located slot (render-stmt's segment guard).
  const provFields = isRoot ? entity.fields.filter((f) => f.provenanced) : [];
  if (provFields.length > 0) {
    fieldLines.push("");
    for (const f of provFields) {
      if (persistence) {
        fieldLines.push(`    @${JDBC_TYPE_CODE}(${SQL_TYPES}.JSON)`);
        fieldLines.push(`    @${JPA("Column")}(name = "${snake(f.name)}_provenance")`);
      }
      fieldLines.push(`    ProvLineage ${DOMAIN_NAMES.java.binding(f.name)}Provenance;`);
    }
    fieldLines.push(
      `    private final transient List<ProvLineage> _lineages = new ${ARRAY_LIST}<>();`,
    );
  }
  if (isRoot) {
    fieldLines.push("");
    fieldLines.push(
      `    private final transient List<DomainEvent> _domainEvents = new ${ARRAY_LIST}<>();`,
    );
  }

  // --- accessors -----------------------------------------------------------
  const accessorLines: string[] = [];
  const accessor = (type: string, name: string, expr = name): void => {
    accessorLines.push(`    public ${type} ${name}() {`);
    accessorLines.push(`        return ${expr};`);
    accessorLines.push(`    }`);
    accessorLines.push("");
  };
  if (!superType?.sharesIdentity) accessor(idClass, "id");
  if (!isRoot) accessor(javaProjectRef(`${persistence?.parentEntityName ?? rootName}Id`), parentId);
  for (const f of entity.fields) {
    if (superType?.fieldNames.has(f.name)) continue;
    if (isRefCollectionType(f.type)) {
      accessor(
        renderJavaType(f.type),
        DOMAIN_NAMES.java.binding(f.name),
        `List.copyOf(${DOMAIN_NAMES.java.binding(f.name)})`,
      );
    } else {
      accessor(renderJavaType(f.type), DOMAIN_NAMES.java.binding(f.name));
    }
  }
  for (const c of entity.contains) {
    if (c.collection) {
      accessor(
        `List<${javaProjectRef(c.partName)}>`,
        DOMAIN_NAMES.java.binding(c.name),
        `List.copyOf(${DOMAIN_NAMES.java.binding(c.name)})`,
      );
    } else {
      accessor(javaProjectRef(c.partName), DOMAIN_NAMES.java.binding(c.name));
    }
  }
  // Co-located provenance lineage accessor (current value's lineage; null
  // before the field's first provenanced write) — surfaced on the wire DTO.
  for (const f of provFields) {
    accessor("ProvLineage", `${DOMAIN_NAMES.java.binding(f.name)}Provenance`);
  }

  // --- derived / functions ---------------------------------------------------
  const ownDerived = superType?.derivedNames
    ? entity.derived.filter((d) => !superType.derivedNames!.has(d.name))
    : entity.derived;
  const derivedLines = ownDerived.flatMap((d) => [
    `    public ${renderJavaType(d.type)} ${DOMAIN_NAMES.java.method(d.name)}() {`,
    `        return ${renderJavaExpr(d.expr, renderCtx)};`,
    `    }`,
    ``,
  ]);
  // Roots with an `inspect` derived get a delegating toString — useful in
  // exceptions / debugger / log destructuring (mirrors .NET).
  if (isRoot && entity.derived.some((d) => d.name === "inspect")) {
    derivedLines.push(
      `    @Override`,
      `    public String toString() {`,
      `        return inspect();`,
      `    }`,
      ``,
    );
  }
  const fnLines = entity.functions.flatMap((fn) => {
    const params = fn.params
      .map((p) => `${renderJavaType(p.type)} ${DOMAIN_NAMES.java.binding(p.name)}`)
      .join(", ");
    // PUBLIC, like the operations below — see the matching note in the node
    // emitter.  `<Agg>Service.<op>` re-evaluates the hoisted `when` gate post-
    // load and serves the `can_<op>` query from it, and a workflow body calls a
    // function across aggregates; `private` made each of those a javac
    // "has private access" on a model that validated `0 error(s)`.
    const open = `    public ${renderJavaType(fn.returnType)} ${DOMAIN_NAMES.java.method(fn.name)}(${params}) {`;
    // The params are method locals a body lambda may not redeclare.
    const fnCtx = withLambdaScope(
      renderCtx,
      fn.params.map((p) => DOMAIN_NAMES.java.binding(p.name)),
    );
    // Expression form keeps its single `return expr;`; block form
    // (domain-services.md rev. 4) emits its lowered statements.
    const bodyLine =
      "expr" in fn.body
        ? `        return ${renderJavaExpr(fn.body.expr, fnCtx)};`
        : renderJavaStatements(fn.body.stmts, fnCtx);
    return [open, bodyLine, `    }`, ``];
  });

  // --- operations ------------------------------------------------------------
  // The `when` state gate (canCommand, criterion.md) rendered at the DOMAIN
  // method entry.  `OrderService.<op>` emits the same check post-load so the
  // HTTP answer (409 + problem envelope) is produced before the aggregate is
  // touched; this line is what makes the refusal a property of the DOMAIN
  // rather than of one transport, so the `@EventListener` workflow dispatcher,
  // a saga cascade or an extern handler calling `aggregate.<op>()` directly
  // refuses too (M-T6.38).
  // An operation method's own locals — its params (and the trailing
  // `currentUser`) — which a body lambda may not redeclare.
  const opScope = (op: (typeof operations)[number]): JavaRenderContext =>
    withLambdaScope(renderCtx, [
      ...op.params.map((p) => DOMAIN_NAMES.java.binding(p.name)),
      ...(operationBodyUsesCurrentUser(op) ? ["currentUser"] : []),
    ]);
  // A `when` that reads a repository (an in-app `exists`) is the service's
  // alone: the domain has no repository, and phase ⑦ refuses an in-app call
  // to such an operation (`loom.exists-outside-query#guarded-call`).
  const whenGate = (op: (typeof operations)[number]): string | null =>
    op.when && !readsRepository(op.when)
      ? `        if (!(${renderJavaExpr(op.when, opScope(op))})) throw new DisallowedException(${JSON.stringify(
          disallowedDetail(op.name, entity.name),
        )});`
      : null;
  const opLines: string[] = [];
  for (const op of operations) {
    const usesUser = operationBodyUsesCurrentUser(op);
    const opCtx = opScope(op);
    // The leading `requires` gates are hoisted to the calling service
    // (op-gates.ts) — the entity renders only what remains.
    const opBody = operationBody(op);
    const baseParams = op.params
      .map((p) => `${renderJavaType(p.type)} ${DOMAIN_NAMES.java.binding(p.name)}`)
      .join(", ");
    const params = [baseParams, usesUser ? `${userType} currentUser` : ""]
      .filter(Boolean)
      .join(", ");
    const traceCtx = {
      emitTrace,
      aggregate: entity.name,
      op: op.name,
      eventSourced,
      domainFloorCodes: true,
    };
    if (op.extern) {
      // Extern op (extern-domain-extension-point.md §3a, D2): the op body is a
      // hand-written domain hook Loom can't express.  The generated method runs
      // the preconditions inline, delegates to the co-located, scaffold-once
      // `<Agg>Extern` hook (a static method that reaches this aggregate's
      // package-private fields + `_raiseEvent` natively), then re-asserts
      // invariants — the same load → preconditions → hook → invariants → save
      // flow as before, only *what the hook is* changed (from an injected
      // application-layer handler to a domain-internal extension point).
      opLines.push(`    public void ${DOMAIN_NAMES.java.method(op.name)}(${params}) {`);
      const externGate = whenGate(op);
      if (externGate) opLines.push(externGate);
      const body = renderJavaStatements(opBody, opCtx, traceCtx);
      if (body.length > 0) opLines.push(body);
      const hookArgs = [
        "this",
        ...op.params.map((p) => DOMAIN_NAMES.java.binding(p.name)),
        ...(usesUser ? ["currentUser"] : []),
      ].join(", ");
      opLines.push(`        // ${HOOK_CONTRACT_NOTE}`);
      opLines.push(
        `        ${entity.name}Extern.${DOMAIN_NAMES.java.method(op.name)}(${hookArgs});`,
      );
      opLines.push(
        emitTrace
          ? `        this._assertInvariants("${op.name}");`
          : `        this._assertInvariants();`,
      );
      opLines.push(`    }`);
      opLines.push("");
      continue;
    }
    const visibility = op.visibility === "public" ? "public" : "private";
    const retUnion = options.operationReturnUnions?.get(op.name);
    const retType = op.returnType ? renderJavaType(op.returnType) : "void";
    opLines.push(`    ${visibility} ${retType} ${DOMAIN_NAMES.java.method(op.name)}(${params}) {`);
    const gate = whenGate(op);
    if (gate) opLines.push(gate);
    // Chunked (one string per statement) rather than the pre-joined
    // `renderJavaStatements` here — `renderJavaStatements` IS
    // `chunks.join("\n")` by construction, so `body` below is byte-identical
    // either way, but the per-chunk list lets us surface per-statement
    // sub-regions to the caller that owns the recorder + this file's final
    // content (source-map — see `OpFragment`).  Extern check bodies and
    // lifecycle appliers are out of scope.
    const chunks = renderJavaStatementChunks(
      opBody,
      retUnion ? { ...opCtx, returnUnion: retUnion } : opCtx,
      traceCtx,
    );
    const body = chunks.join("\n");
    if (options.opFragments && chunks.length > 0) {
      options.opFragments.push({
        fragmentText: body,
        subRegions: [
          // F-021 — see `declarationSubRegion`.
          ...declarationSubRegion(op.origin, chunks, `${options.construct}.${op.name}`),
          ...statementSubRegions(opBody, chunks, `${options.construct}.${op.name}`),
        ],
      });
    }
    if (body.length > 0) opLines.push(body);
    if (!op.returnType) {
      opLines.push(
        emitTrace
          ? `        this._assertInvariants("${op.name}");`
          : `        this._assertInvariants();`,
      );
    }
    opLines.push(`    }`);
    opLines.push("");
  }

  // --- extern hooks / pullEvents ----------------------------------------------
  const externHookLines: string[] =
    isRoot && hasExtern
      ? [
          `    /** Raise a domain event from a user-supplied extern handler. */`,
          `    public void _raiseEvent(DomainEvent event) {`,
          `        _domainEvents.add(event);`,
          `    }`,
          ``,
        ]
      : [];
  // Optimistic concurrency (`versioned`): the repository's save path owns the
  // counter (see emit/repository.ts) — it issues the guarded
  // `update … set version = version + 1 where id = ? and version = ?` and then
  // reflects the new value onto the in-memory aggregate through this mutator,
  // so the response DTO and the row can never disagree.  Public, so a
  // repository in any package can call it.
  const versionFieldName =
    (persistence || options.documentRoot === true) && isAgg(entity) && aggregateIsVersioned(entity)
      ? entity.fields.find(
          (f) => f.name === ROW_VERSION_FIELD && !superType?.fieldNames.has(f.name),
        )?.name
      : undefined;
  const applyVersionLines: string[] =
    versionFieldName !== undefined
      ? [
          `    /** Internal: reflect the persisted command counter onto this instance. */`,
          `    public void _applyVersion(int next) {`,
          `        this.${versionFieldName} = next;`,
          `    }`,
          ``,
        ]
      : [];
  // An event-sourced root's repository `save` APPENDS the recorded events to
  // the stream and the service then PUBLISHES them with `pullEvents()`, so the
  // append cannot drain the buffer: it reads the not-yet-appended tail through
  // `_unappendedEvents()` and marks it appended, leaving every event for the
  // publisher.  The mark makes a second `save` before the publish append
  // nothing twice, and the publish (`pullEvents`) resets it with the buffer.
  const esAppendLines =
    isRoot && eventSourced
      ? [
          `    private transient int _appended;`,
          ``,
          `    /** Internal: events recorded since the last append, left in the buffer for publishing. */`,
          `    public List<DomainEvent> _unappendedEvents() {`,
          `        return List.copyOf(_domainEvents.subList(_appended, _domainEvents.size()));`,
          `    }`,
          ``,
          `    /** Internal: every recorded event is now in the stream. */`,
          `    public void _markAppended() {`,
          `        _appended = _domainEvents.size();`,
          `    }`,
          ``,
          // The stream's tenant is metadata of its stored events, not folded
          // state: the repository adopts it onto the `tenantOwned` fields after
          // the fold, so the instance answers like a `tenantOwned` row.
          ...(isAgg(entity) && isTenantScopedStream(entity)
            ? [
                `    /** Internal: adopt the stream's tenant metadata (stored-event metadata, never an event payload). */`,
                `    public void _adoptStreamTenant(${STREAM_TENANT_METADATA.map((m) => `String ${m.field}`).join(", ")}) {`,
                ...STREAM_TENANT_METADATA.map((m) => `        this.${m.field} = ${m.field};`),
                `    }`,
                ``,
              ]
            : []),
        ]
      : [];
  const pullEventsLines = isRoot
    ? [
        ...esAppendLines,
        `    public List<DomainEvent> pullEvents() {`,
        `        var copy = List.copyOf(_domainEvents);`,
        `        _domainEvents.clear();`,
        eventSourced ? `        _appended = 0;` : null,
        `        return copy;`,
        `    }`,
        ``,
      ].filter((l): l is string => l !== null)
    : [];
  // Drain the per-write lineage buffer after a save (the Java mirror of the
  // Hono/.NET `DrainProv()`); the repository persists one provenance_records
  // row per entry inside the save transaction.
  const drainProvLines =
    provFields.length > 0
      ? [
          `    public List<ProvLineage> drainLineages() {`,
          `        var copy = List.copyOf(_lineages);`,
          `        _lineages.clear();`,
          `        return copy;`,
          `    }`,
          ``,
        ]
      : [];

  // --- event-sourcing fold (appliers) ------------------------------------------
  const applierLines: string[] = [];
  if (isRoot && eventSourced && appliers.length > 0) {
    for (const ap of appliers) {
      applierLines.push(
        `    private void _apply${ap.event}(${javaEventRef(ap.event)} ${ap.param}) {`,
      );
      const body = renderJavaStatements(ap.statements, withLambdaScope(renderCtx, [ap.param]), {
        emitTrace,
        aggregate: entity.name,
        op: `apply(${ap.event})`,
        eventSourced,
      });
      if (body.length > 0) applierLines.push(body);
      applierLines.push(`    }`);
      applierLines.push("");
    }
    applierLines.push(`    void _apply(DomainEvent event) {`);
    applierLines.push(`        switch (event) {`);
    for (const ap of appliers) {
      applierLines.push(`            case ${javaEventRef(ap.event)} e -> _apply${ap.event}(e);`);
    }
    applierLines.push(`            default -> { }`);
    applierLines.push(`        }`);
    applierLines.push(`    }`);
    applierLines.push("");
    // The stream version this instance was folded to (M-T6.98) — the EXPECTED
    // version of its next append.  The event store continues from it and then
    // advances it, so a second handle loaded at the same version re-inserts a
    // version the first already wrote and loses the (stream_type, stream_id,
    // version) key — the RS-40 409 — instead of keeping a decision taken on a
    // stale fold.  Public accessors, so a store in any package can call them.
    applierLines.push(`    private transient int _streamVersion;`);
    applierLines.push("");
    applierLines.push(`    /** Internal: the stream version this instance was folded to. */`);
    applierLines.push(`    public int _streamVersion() {`);
    applierLines.push(`        return _streamVersion;`);
    applierLines.push(`    }`);
    applierLines.push("");
    applierLines.push(`    /** Internal: advance the folded stream version after an append. */`);
    applierLines.push(`    public void _streamVersion(int next) {`);
    applierLines.push(`        this._streamVersion = next;`);
    applierLines.push(`    }`);
    applierLines.push("");
    applierLines.push(
      `    public static ${javaProjectRef(entity.name)} _fromEvents(${idClass} id, List<DomainEvent> events) {`,
    );
    applierLines.push(`        var ${instance} = new ${javaProjectRef(entity.name)}();`);
    applierLines.push(`        ${instance}.id = id;`);
    applierLines.push(`        for (var event : events) ${instance}._apply(event);`);
    // A stream is gap-free from 1, so the folded count IS its head version.
    applierLines.push(`        ${instance}._streamVersion = events.size();`);
    applierLines.push(
      emitTrace
        ? `        ${instance}._assertInvariants("<init>");`
        : `        ${instance}._assertInvariants();`,
    );
    applierLines.push(`        return ${instance};`);
    applierLines.push(`    }`);
    applierLines.push("");
  }

  // --- event-sourced construction ----------------------------------------------
  const esCreateFactoryLines: string[] =
    isRoot && eventSourced && esCreate
      ? [
          `    public static ${javaProjectRef(entity.name)} create(${esCreate.params
            .map((p) => `${renderJavaType(p.type)} ${DOMAIN_NAMES.java.binding(p.name)}`)
            .join(", ")}) {`,
          `        var ${instance} = new ${javaProjectRef(entity.name)}();`,
          `        ${instance}.id = ${idClass}.newId();`,
          `        ${instance}._initialize(${esCreate.params.map((p) => DOMAIN_NAMES.java.binding(p.name)).join(", ")});`,
          `        return ${instance};`,
          `    }`,
          ``,
          `    private void _initialize(${esCreate.params
            .map((p) => `${renderJavaType(p.type)} ${DOMAIN_NAMES.java.binding(p.name)}`)
            .join(", ")}) {`,
          renderJavaStatements(
            esCreate.statements,
            withLambdaScope(
              renderCtx,
              esCreate.params.map((p) => DOMAIN_NAMES.java.binding(p.name)),
            ),
            {
              emitTrace,
              aggregate: entity.name,
              op: esCreate.name,
              eventSourced,
            },
          ),
          `    }`,
          ``,
        ]
      : [];

  // --- invariants -----------------------------------------------------------------
  const invariantLines = entity.invariants.flatMap((inv, i) => {
    // A NAMED rule carries its wire code + pointer THROUGH the throw; an
    // unnamed one keeps the text-only throw with the generic text.
    const code = domainFloorCode(inv.message);
    const text = JSON.stringify(floorRuleText(inv));
    const thrown = code
      ? `throw new DomainException(${text}, DomainException.Kind.INVARIANT, ${JSON.stringify(code)}, ${JSON.stringify(domainFloorPointer(inv))}${javaRuleParamsTail(inv, (e) => renderJavaExpr(e, renderCtx))})`
      : `throw new DomainException(${text}, DomainException.Kind.INVARIANT)`;
    if (!emitTrace) {
      const check = inv.guard
        ? `if ((${renderJavaExpr(inv.guard, renderCtx)}) && !(${renderJavaExpr(inv.expr, renderCtx)}))`
        : `if (!(${renderJavaExpr(inv.expr, renderCtx)}))`;
      return [`        ${check} ${thrown};`];
    }
    const ok = `__holds__${i}`;
    const traceCall = `DomainLog.trace("invariant_evaluated", "${entity.name}", __operation, ${JSON.stringify(inv.source)}, ${ok});`;
    if (inv.guard) {
      return [
        `        if (${renderJavaExpr(inv.guard, renderCtx)}) {`,
        `            var ${ok} = (${renderJavaExpr(inv.expr, renderCtx)});`,
        `            ${traceCall}`,
        `            if (!${ok}) ${thrown};`,
        `        }`,
      ];
    }
    return [
      `        var ${ok} = (${renderJavaExpr(inv.expr, renderCtx)});`,
      `        ${traceCall}`,
      `        if (!${ok}) ${thrown};`,
    ];
  });
  const assertLines = [
    `    public void _assertInvariants(${emitTrace ? "String __operation" : ""}) {`,
    ...invariantLines,
    `    }`,
  ];

  // --- factories --------------------------------------------------------------------
  // Public create — constructible, state-based roots only (event-sourced
  // construction goes through the `_initialize` emit-and-fold path above).
  const createBody = isAgg(entity) ? createBodyStatements(entity) : [];
  const createParams = isAgg(entity) ? createBodyParams(entity) : [];
  const createPublicLines: string[] =
    isRoot && isAgg(entity) && hasCreate(entity) && !eventSourced
      ? [
          // Java has neither optional nor named parameters, so "the caller
          // omitted this" is spelled `null` on a BOXED parameter — which is
          // also exactly what the create DTO already sends for an omittable
          // field (emit/dto.ts boxes them for the same reason).  The factory,
          // not the service, then materializes the declared default: a default
          // is a construction rule, and keeping it here means one site per
          // backend owns it instead of the wire layer restating it.
          `    public static ${javaProjectRef(entity.name)} create(${createInputFieldList
            .map(
              (f) =>
                `${renderJavaType(javaFactoryDefault(f) === undefined ? f.type : { kind: "optional", inner: f.type })} ${DOMAIN_NAMES.java.binding(f.name)}`,
            )
            .join(", ")}) {`,
          `        var ${instance} = new ${javaProjectRef(entity.name)}();`,
          `        ${instance}.id = ${idClass}.newId();`,
          ...createInputFieldList.map((f) => {
            const dflt = javaFactoryDefault(f);
            const t = f.type.kind === "optional" ? f.type.inner : f.type;
            // A collection the CALLER passes is copied into a mutable list: an
            // immutable `List.of()` (what a domain `test` body's `[]` renders to)
            // stored as-is made the first `charges += c` after create throw
            // UnsupportedOperationException — the same pitfall the defaults below
            // avoid, reached through the argument instead (found by M-T6.94's
            // corpus case).
            const given =
              t.kind === "array"
                ? `new ${ARRAY_LIST}<>(${DOMAIN_NAMES.java.binding(f.name)})`
                : DOMAIN_NAMES.java.binding(f.name);
            // `!= null`, not a truthiness test: an explicit 0/""/false survives.
            return `        ${instance}.${DOMAIN_NAMES.java.binding(f.name)} = ${
              dflt === undefined
                ? t.kind === "array"
                  ? `${DOMAIN_NAMES.java.binding(f.name)} != null ? ${given} : null`
                  : DOMAIN_NAMES.java.binding(f.name)
                : `${DOMAIN_NAMES.java.binding(f.name)} != null ? ${given} : ${dflt}`
            };`;
          }),
          // Server-seeded literal defaults (RS-11): fields outside the create-
          // input set (`token`/`protected`/`stamped`/`internal`) whose default is a
          // construction-time constant — the `versioned` capability's
          // `token version: int = 1` is the canonical case.  Setting it here (a
          // non-"unsaved" value) makes Hibernate keep it as the seed and INSERT
          // 1, so a created versioned aggregate reads back at version 1 rather
          // than the primitive-int 0.  `money` counts: `renderJavaExpr` emits
          // `new BigDecimal("2.50")`, so a `money managed = money("2.50")` no
          // longer INSERTs a null into its NOT NULL column.
          ...(isAgg(entity)
            ? constructionSeededFields(
                entity.fields,
                new Set(createInputFieldList.map((f) => f.name)),
              ).map(
                (f) =>
                  `        ${instance}.${DOMAIN_NAMES.java.binding(f.name)} = ${renderJavaExpr(f.default, renderCtx)};`,
              )
            : []),
          // A field a narrowed `create(…)` leaves out with no declared default
          // is a bare `bool` or a collection (`loom.create-param-required-
          // omitted` refuses the rest); seed its omission value, or the column
          // would INSERT null.
          ...(isAgg(entity)
            ? forCreateInput(entity.fields)
                .filter(
                  (f) =>
                    !createInputFieldList.some((c) => c.name === f.name) && f.default === undefined,
                )
                .flatMap((f) => {
                  const v = javaFactoryDefault(f);
                  return v === undefined
                    ? []
                    : [`        ${instance}.${DOMAIN_NAMES.java.binding(f.name)} = ${v};`];
                })
            : []),
          // A server-owned field with no default (`protected openedAt: datetime`)
          // takes the shared language-defined seed — the value node and python
          // name too.  Left unassigned it went into its NOT NULL column as NULL
          // (500), for every type Java has no primitive zero for.
          ...(isAgg(entity)
            ? serverSeededFields(entity).map(
                ({ field, seed }) =>
                  `        ${instance}.${DOMAIN_NAMES.java.binding(field.name)} = ${javaServerInitSeed(seed, field.type)};`,
              )
            : []),
          emitTrace
            ? `        ${instance}._assertInvariants("<init>");`
            : `        ${instance}._assertInvariants();`,
          // The create body (`createBodyStatements`) runs against the
          // constructed instance, exactly like an operation body: params as
          // locals, unlisted fields already at their declared defaults.
          ...(createBody.length > 0
            ? [
                `        ${instance}._applyCreate(${createParams.map((p) => DOMAIN_NAMES.java.binding(p.name)).join(", ")});`,
              ]
            : []),
          `        return ${instance};`,
          `    }`,
          ``,
          ...(createBody.length > 0
            ? [
                `    private void _applyCreate(${createParams
                  .map((p) => `${renderJavaType(p.type)} ${DOMAIN_NAMES.java.binding(p.name)}`)
                  .join(", ")}) {`,
                renderJavaStatements(createBody, renderCtx, {
                  emitTrace,
                  aggregate: entity.name,
                  op: "create",
                  eventSourced,
                  domainFloorCodes: true,
                }),
                `    }`,
                ``,
              ]
            : []),
        ]
      : [];
  // Part factory — the target of the renderer's `new <Part>` arm:
  // positional (parent first, then every declared field in order).
  // Single-containment parts take the parent *entity* (the hidden
  // owning `_parent` @OneToOne needs the instance); collection parts
  // take the parent id (their FK is written by the root's @JoinColumn).
  const oneToOneParent = persistence?.oneToOneParentOf;
  // A part with its OWN nested containments accepts those children as trailing
  // factory params (`new Shipment { carrier, labels: [...] }`), populating the
  // @OneToMany collections so a cascade persist writes them with the FK stamped
  // from the relationship.  Only parts that declare containments carry these —
  // and part-in-part nesting only exists in nested models, so a plain part is
  // byte-identical.
  const partContainParams = entity.contains.map((c) =>
    c.collection
      ? `List<${javaProjectRef(c.partName)}> ${DOMAIN_NAMES.java.binding(c.name)}`
      : `${javaProjectRef(c.partName)} ${DOMAIN_NAMES.java.binding(c.name)}`,
  );
  const partContainPopulate = entity.contains.map((c) =>
    c.collection
      ? `        if (${DOMAIN_NAMES.java.binding(c.name)} != null) ${instance}.${DOMAIN_NAMES.java.binding(c.name)}.addAll(${DOMAIN_NAMES.java.binding(c.name)});`
      : `        ${instance}.${DOMAIN_NAMES.java.binding(c.name)} = ${DOMAIN_NAMES.java.binding(c.name)};`,
  );
  const partFactoryLines: string[] = !isRoot
    ? [
        `    public static ${javaProjectRef(entity.name)} _of(${[
          oneToOneParent
            ? `${javaProjectRef(oneToOneParent)} parent`
            : `${javaIdRef(persistence?.parentEntityName ?? rootName)} ${parentId}`,
          ...entity.fields.map(
            (f) => `${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)}`,
          ),
          ...partContainParams,
        ].join(", ")}) {`,
        `        var ${instance} = new ${javaProjectRef(entity.name)}();`,
        `        ${instance}.id = ${javaIdRef(entity.name)}.newId();`,
        ...(oneToOneParent
          ? [
              `        ${instance}._parent = parent;`,
              `        ${instance}.${parentId} = parent.id();`,
            ]
          : [`        ${instance}.${parentId} = ${parentId};`]),
        ...entity.fields.map(
          (f) =>
            `        ${instance}.${DOMAIN_NAMES.java.binding(f.name)} = ${DOMAIN_NAMES.java.binding(f.name)};`,
        ),
        ...partContainPopulate,
        emitTrace
          ? `        ${instance}._assertInvariants("<init>");`
          : `        ${instance}._assertInvariants();`,
        `        return ${instance};`,
        `    }`,
        ``,
      ]
    : [];

  const jmolecules = isRoot
    ? "@org.jmolecules.ddd.annotation.AggregateRoot"
    : // jakarta.persistence.Entity shares the simple name — keep both
      // fully-qualified on parts so neither import shadows the other.
      "@org.jmolecules.ddd.annotation.Entity";

  // Hook-evaluated stamps (claim-valued principal reads and computed values)
  // → explicit JPA lifecycle callbacks.  The @PrePersist arm applies create +
  // update assignments (a fresh row is both created and current, matching the
  // @LastModified* fill-on-insert semantics and the node insert branch); the
  // @PreUpdate arm re-applies only the update-event ones.  A computed value
  // reads `this` — the entity about to be written — and is assigned
  // unconditionally, exactly like the clock the auditing listener supplies.  A
  // principal read goes through CurrentUserAccessor (entity callbacks can't
  // inject beans) and a principal-less save (seed / system) leaves those
  // columns unstamped — the write-side analogue of the repository filter's
  // null-safe SpEL accessor.
  const claimStampHookLines: string[] = [];
  // A document root has no persistence context, so the methods emit WITHOUT the
  // JPA annotations and the service calls them directly (see documentClaimStamps).
  const plainStampHooks = !persistence && options.documentClaimStamps === true;
  if ((persistence || plainStampHooks) && claimStamps.length > 0) {
    const assign = (s: { field: string; value: ExprIR }): string =>
      `        this.${s.field} = ${renderJavaExpr(s.value, renderCtx)};`;
    // F-018 — refuse a principal whose claim is absent BEFORE assigning.  After
    // the assignment the null is on the entity and the NOT NULL violation is
    // Hibernate's to report at flush, as an opaque 500.
    const claimGuards = (event: "create" | "update"): string[] =>
      isAgg(entity)
        ? requiredClaimStamps(entity, event).flatMap((stamp) => [
            `        if (currentUser.${stamp.claim}() == null${stamp.claimIsString ? ` || currentUser.${stamp.claim}().isEmpty()` : ""}) {`,
            `            throw new ForbiddenException(${JSON.stringify(missingClaimMessage(stamp))});`,
            `        }`,
          ])
        : [];
    const hookBody = (
      stamps: readonly { field: string; value: ExprIR }[],
      event: "create" | "update",
    ): string[] => {
      const computed = stamps.filter((s) => !exprUsesCurrentUser(s.value));
      const principal = stamps.filter((s) => exprUsesCurrentUser(s.value));
      return [
        ...computed.map(assign),
        ...(principal.length > 0
          ? [
              `        var currentUser = ${currentUserAccessor}.currentOrNull();`,
              `        if (currentUser == null) return;`,
              ...claimGuards(event),
              ...principal.map(assign),
            ]
          : []),
      ];
    };
    const createStamps = claimStamps.filter((s) => s.event === "create");
    if (createStamps.length > 0) {
      claimStampHookLines.push(
        ...(plainStampHooks ? [] : [`    @${JPA("PrePersist")}`]),
        // An event stream's repository and a document service stamp a new aggregate
        // from another package.
        `    ${eventSourced || plainStampHooks ? "public " : ""}void _stampOnCreate() {`,
        ...hookBody(createStamps, "create"),
        `    }`,
        ``,
      );
    }
    const updateStamps = claimStamps.filter((s) => s.event === "update");
    if (updateStamps.length > 0) {
      claimStampHookLines.push(
        ...(plainStampHooks ? [] : [`    @${JPA("PreUpdate")}`]),
        `    void _stampOnUpdate() {`,
        ...hookBody(updateStamps, "update"),
        `    }`,
        ``,
      );
    }
  }

  const body = [
    ...derivedLines,
    ...fnLines,
    ...opLines,
    ...claimStampHookLines,
    ...externHookLines,
    ...applyVersionLines,
    ...pullEventsLines,
    ...drainProvLines,
    ...assertLines,
    "",
    ...createPublicLines,
    ...partFactoryLines,
    ...applierLines,
    ...esCreateFactoryLines,
  ];
  while (body.length > 0 && body[body.length - 1] === "") body.pop();

  // The entity's static restrictions (capability-filter.ts
  // `restrictionHostFor`): never-bypassed ones in `@SQLRestriction`, bypassable
  // ones as auto-enabled named filters.  A TPH concrete hosts none — its root
  // does, kind-guarded.  Principal (tenancy) filters are not static SQL, so
  // they ride the repository's per-query JPQL (emit/repository.ts).
  const host =
    persistence && isRoot && isAgg(entity) && !superType?.sharesIdentity
      ? options.restrictionHost
      : undefined;
  const restrictionAnnotations = host ? renderRestrictionAnnotations(host, entity.name) : [];
  return lines(
    `package ${pkg};`,
    ``,
    `import java.util.List;`,
    ``,
    `import ${kernelPkg(basePkg)}.*;`,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    callsDomainService ? projectTypesImport(basePkg) : null,
    ``,
    // TPH concretes (sharesIdentity) inherit the base's shared @Table —
    // they carry only @Entity + their @DiscriminatorValue (= the kind
    // value every backend stamps).
    persistence && superType?.sharesIdentity
      ? [`@${JPA("Entity")}`, `@${JPA("DiscriminatorValue")}("${entity.name}")`]
      : persistence
        ? jpaClassAnnotations(persistence.tableName, {
            schema: persistence.schema,
            voLookup: persistence.voLookup,
          })
        : null,
    ...restrictionAnnotations,
    // Compose the auditing listener (it stacks with inheritance — no
    // @MappedSuperclass needed, so it doesn't collide with `extends`).
    isAuditable ? `@${JPA("EntityListeners")}(${AUDITING_ENTITY_LISTENER}.class)` : null,
    jmolecules,
    `public class ${entity.name}${superType ? ` extends ${javaRef(superType.pkg ?? pkg, superType.name)}` : ""}${
      isAuditable ? ` implements Auditable` : ""
    } {`,
    ...fieldLines,
    ``,
    `    ${entity.name}() {`,
    `    }`,
    ``,
    ...accessorLines,
    ...body,
    ...renderFilterParamResolvers(host, basePkg),
    `}`,
    ``,
  );
}

/** An entity's restriction annotations.  The never-bypassed restrictions are
 *  one `@SQLRestriction` (always applied, cannot be disabled).  Each
 *  bypassable one is a named filter: `autoEnabled` gives it the same always-on
 *  semantics with no interceptor, and `applyToLoadByKey` keeps by-id and lazy
 *  loads filtered — without it a primary-key load returns the hidden row. */
function renderRestrictionAnnotations(host: RestrictionHost, entity: string): string[] {
  const paramDef = (prm: FilterParam): string =>
    `@${PARAM_DEF}(name = ${JSON.stringify(prm.name)}, type = ${prm.javaType}.class, resolver = ${javaProjectRef(entity)}.${resolverClassName(prm)}.class)`;
  return [
    ...(host.sqlRestriction.length > 0
      ? [`@${SQL_RESTRICTION}(${JSON.stringify(host.sqlRestriction.join(" and "))})`]
      : []),
    ...host.filters.flatMap((f) => {
      const head = `@${FILTER_DEF}(name = ${JSON.stringify(f.name)}, autoEnabled = ${f.autoEnabled}, applyToLoadByKey = true`;
      if (f.params.length === 0) return [`${head})`];
      return [
        `${head}, parameters = {`,
        ...f.params.map((prm, i) => `    ${paramDef(prm)}${i < f.params.length - 1 ? "," : ""}`),
        `})`,
      ];
    }),
    ...host.filters.map(
      (f) =>
        `@${FILTER}(name = ${JSON.stringify(f.name)}, condition = ${JSON.stringify(f.condition)})`,
    ),
  ];
}

/** The nested class resolving one principal filter parameter. */
function resolverClassName(prm: FilterParam): string {
  return `${DOMAIN_NAMES.java.type(prm.name)}Parameter`;
}

/** The resolver classes an entity's principal filter parameters name: each a
 *  `Supplier` Hibernate calls whenever it binds the parameter, reading the
 *  ambient request principal — so the value is the principal of the query
 *  being run, never one captured when the session opened.  The value is the
 *  same Java expression the JPQL EntityManager mode binds (`principalBindExpr`):
 *  null, or false, without a principal. */
function renderFilterParamResolvers(host: RestrictionHost | undefined, basePkg: string): string[] {
  if (!host) return [];
  const params = new Map<string, FilterParam>();
  for (const f of host.filters) for (const prm of f.params) params.set(prm.name, prm);
  if (params.size === 0) return [];
  const accessor = javaRef(authPkg(basePkg), "CurrentUserAccessor");
  return [...params.values()].flatMap((prm) => [
    ``,
    `    /** Resolves the \`${prm.name}\` filter parameter from the request principal. */`,
    `    public static final class ${resolverClassName(prm)} implements java.util.function.Supplier<${prm.javaType}> {`,
    `        @Override`,
    `        public ${prm.javaType} get() {`,
    `            var __caller = ${accessor}.currentOrNull();`,
    `            return ${principalBindExpr(prm.entry, "__caller")};`,
    `        }`,
    `    }`,
  ]);
}

/** The abstract base class for TPC / TPH hierarchies.  TPH bases own the
 *  shared `<Base>Id`; TPC bases are id-less (each concrete keeps its own
 *  typed id).  Fields are package-private like every entity; accessors
 *  public. */
export function renderJavaAbstractBaseEntity(
  base: EnrichedAggregateIR,
  basePkg: string,
  pkg: string,
  options: {
    tph?: boolean;
    /** The TPH base has a shared-table concrete (`isDiscriminatedTphBase`), so
     *  it maps SINGLE_TABLE inheritance over the `kind` column.  A childless
     *  base maps a plain entity on a table with no `kind` column. */
    discriminated?: boolean;
    persistence?: {
      /** The hierarchy's shared table (`aggregateTableName`). */
      tableName: string;
      schema?: string;
      voLookup: ReadonlyMap<string, readonly FieldIR[]>;
      mangledEnums?: ReadonlySet<string>;
    };
    /** TPH root only: every static restriction of the hierarchy — the
     *  root's own and each concrete's, kind-guarded.  Hibernate refuses
     *  `@SQLRestriction` on a SINGLE_TABLE subclass and applies a subclass
     *  `@Filter` only to queries of that subclass, so the root hosts them all
     *  (capability-filter.ts `restrictionHostFor`). */
    restrictionHost?: RestrictionHost;
  } = {},
): string {
  const renderCtx: JavaRenderContext = { thisName: "this", agg: base };
  const hostedRestrictions =
    options.persistence && options.tph && options.restrictionHost
      ? renderRestrictionAnnotations(options.restrictionHost, base.name)
      : [];
  const persistence = options.persistence;
  // `protected` — each concrete lives in its own feature package, and its
  // factories / operations write through these fields.
  const idLines = options.tph
    ? [
        ...(persistence
          ? [
              `    @${JPA("EmbeddedId")}`,
              `    @${JPA("AttributeOverride")}(name = "value", column = @${JPA("Column")}(name = "id"))`,
            ]
          : []),
        `    protected ${javaIdRef(base.name)} id;`,
      ]
    : [];
  const idAccessor = options.tph
    ? [`    public ${javaIdRef(base.name)} id() {`, `        return id;`, `    }`, ``]
    : // TPC bases are id-less (each concrete owns its typed id), but the base's
      // derived members (e.g. `inspect`) may read `id`.  Declare an abstract
      // getter the concretes covariantly override (`<Concrete>Id id()` is a
      // subtype of `Object id()`), so the base compiles standalone.
      [`    public abstract Object id();`, ``];
  const fieldLines = base.fields.flatMap((f) => [
    // TPC bases are @MappedSuperclass — their column mappings flatten
    // into each concrete's own table (the schema merges base + own
    // fields per concrete).  TPH bases are real @Entity roots of the
    // SINGLE_TABLE hierarchy — same per-field bindings, shared table.
    ...(persistence
      ? jpaFieldAnnotations(f, base, {
          schema: persistence.schema,
          voLookup: persistence.voLookup,
          mangledEnums: persistence.mangledEnums,
        })
      : []),
    `    protected ${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)};`,
  ]);
  const accessorLines = base.fields.flatMap((f) => [
    `    public ${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)}() {`,
    `        return ${DOMAIN_NAMES.java.binding(f.name)};`,
    `    }`,
    ``,
  ]);
  // TPC bases have no `id` field — base-field/id reads in a derived body must
  // go through the public accessors (`this.id()` / `this.label()`), not direct
  // field access.  TPH bases own the shared id field, so keep field reads.
  const derivedRenderCtx: JavaRenderContext = options.tph
    ? renderCtx
    : { ...renderCtx, accessorProps: true };
  const derivedLines = base.derived.flatMap((d) => [
    `    public ${renderJavaType(d.type)} ${DOMAIN_NAMES.java.method(d.name)}() {`,
    `        return ${renderJavaExpr(d.expr, derivedRenderCtx)};`,
    `    }`,
    ``,
  ]);
  // Optimistic concurrency on an INHERITED aggregate: the `version` token field
  // is declared once, on the base — the concretes skip inherited fields — so the
  // repository's counter mutator has to live HERE or it lives nowhere.  Same
  // command-driven contract as the flat case (renderJavaEntity above); the base
  // deliberately carries NO `@Version` (RS-20 — Hibernate's counter tracks row
  // dirtiness, the capability declares persisted commands).
  const baseVersionField =
    persistence && aggregateIsVersioned(base)
      ? base.fields.find((f) => f.name === ROW_VERSION_FIELD)?.name
      : undefined;
  const applyVersionLines: string[] =
    baseVersionField !== undefined
      ? [
          `    /** Internal: reflect the persisted command counter onto this instance. */`,
          `    public void _applyVersion(int next) {`,
          `        this.${baseVersionField} = next;`,
          `    }`,
          ``,
        ]
      : [];
  const body = [...accessorLines, ...derivedLines, ...applyVersionLines];
  while (body.length > 0 && body[body.length - 1] === "") body.pop();
  return lines(
    `package ${pkg};`,
    ``,
    `import ${kernelPkg(basePkg)}.*;`,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    ``,
    options.tph
      ? `// Abstract TPH base — the hierarchy maps to one shared table owning the id`
      : `// Abstract TPC base — never instantiated; each concrete maps base + own`,
    options.tph
      ? `// (JPA SINGLE_TABLE; concretes carry @DiscriminatorValue over the kind column).`
      : `// columns onto its own table (JPA @MappedSuperclass).`,
    ...(persistence && options.tph
      ? [
          `@${JPA("Entity")}`,
          `@${JPA("Table")}(name = "${hbIdent(persistence.tableName)}"${persistence.schema ? `, schema = "${persistence.schema}"` : ""})`,
          ...(options.discriminated
            ? [
                `@${JPA("Inheritance")}(strategy = ${JPA("InheritanceType")}.SINGLE_TABLE)`,
                `@${JPA("DiscriminatorColumn")}(name = "kind")`,
              ]
            : []),
          ...hostedRestrictions,
        ]
      : []),
    persistence && !options.tph ? `@${JPA("MappedSuperclass")}` : null,
    `public abstract class ${base.name} {`,
    ...idLines,
    ...fieldLines,
    ``,
    ...idAccessor,
    ...body,
    ...renderFilterParamResolvers(
      options.persistence && options.tph ? options.restrictionHost : undefined,
      basePkg,
    ),
    `}`,
    ``,
  );
}

/** The Java spelling of a shared server-init seed kind
 *  (`src/ir/util/server-init-seed.ts`) for a field of type `t`. */
function javaServerInitSeed(seed: ServerInitSeed, t: TypeIR): string {
  const name = t.kind === "primitive" ? t.name : "";
  switch (seed) {
    case "now":
      return javaInstantTruncate("java.time.Instant.now()");
    case "zero":
      return name === "decimal" ? "java.math.BigDecimal.ZERO" : name === "long" ? "0L" : "0";
    case "false":
      return "false";
    case "empty-string":
      return '""';
    case "empty-collection":
      return "new java.util.ArrayList<>()";
  }
}
