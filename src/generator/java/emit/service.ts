import { isTenantScopedStream } from "../../../ir/enrich/stream-tenancy.js";
import {
  destroyVersionCheck,
  operationVersionCheck,
  readsIfMatch,
  type VersionCheck,
} from "../../../ir/enrich/version-check.js";
import { createInputFields, isRequiredCreateInput } from "../../../ir/enrich/wire-projection.js";
import {
  canOpLadder,
  createLadder,
  destroyLadder,
  findLadder,
  ladderGates,
  ladderPredicates,
  operationLadder,
  probeUndecided,
} from "../../../ir/plan/gate-ladder.js";
import { domainFindShape } from "../../../ir/plan/index.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FieldIR,
  OperationIR,
  ParamIR,
  RepositoryIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, operationUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { maskedHistoryFields } from "../../../ir/util/audit-history.js";
import {
  canonicalCreate,
  canonicalDestroy,
  emitsRestCreate,
} from "../../../ir/util/canonical-lifecycle.js";
import { commandAudited } from "../../../ir/util/command-audited.js";
import { operationNameOf } from "../../../ir/util/declared-request.js";
import { disallowedDetail } from "../../../ir/util/denial-detail.js";
import { existsReadAggregates } from "../../../ir/util/in-app-exists.js";
import { isMergePatchUpdate } from "../../../ir/util/merge-patch.js";
import {
  callerGates,
  isPermissionQueryOp,
  lifecycleGatesUseCurrentUser,
  maskWritePresenceParam,
  operationBodyUsesCurrentUser,
  operationGatesUseCurrentUser,
  type RequiresStmtIR,
} from "../../../ir/util/op-gates.js";
import { eventsCarryRowTenant } from "../../../ir/util/tenant-stance.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { isServerSourcedDefault } from "../../_frontend/server-default.js";
import { javaProjectRef, javaRef } from "../../_imports/java.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { javaLocals, localOf } from "../java-ident.js";
import { J } from "../java-symbols.js";
import {
  authPkg,
  configPkg,
  kernelPkg,
  platformPersistencePkg,
  projectTypesImport,
} from "../layout.js";
import { javaExistsReadField, renderJavaExpr, renderJavaType } from "../render-expr.js";
import {
  javaAuditApiPkg,
  javaHistoryFind,
  renderJavaHistoryMapper,
  renderJavaHistoryServiceMethod,
} from "./audit-history.js";
import { javaNotFoundThrow } from "./common.js";
import { exprsCallDomainService } from "./domain-service.js";
import { hookStampsFor } from "./entity.js";
import { declaredFinds, isPagedAutoAll, isPagedFind } from "./repository.js";
import { returnUnionSpec } from "./unions.js";
import { collectWireToDomainImports, domainToWire, wireJavaType, wireToDomain } from "./wire.js";

// ---------------------------------------------------------------------------
// Application service per aggregate — the layered style's
// Controller → Service → Repository middle.  Owns: request → domain
// mapping (typed parses live here, like the .NET command construction),
// the wire-validator call, the load-mutate-save flow for operations,
// response mapping, and domain-event drainage after save.
// ---------------------------------------------------------------------------

/** Names a generated service METHOD spells itself — the `request` parameter,
 *  the injected fields it dereferences, and its own fixed locals.  A request
 *  field / operation param / finder param whose host identifier lands in the
 *  method's set binds to a `_`-suffixed local instead (`javaLocals`), so it can
 *  neither redeclare a local (`var aggregate`, `var result`, `var found`) nor
 *  shadow a field the method dereferences afterwards (`repository.save(…)`).
 *  Kept per method shape so a name only moves where it actually collides. */
const CREATE_METHOD_NAMES: ReadonlySet<string> = new Set([
  "request",
  "repository",
  "aggregate",
  "currentUser",
  "currentUserAccessor",
  "auditRecords",
  "__after",
]);
const OPERATION_METHOD_NAMES: ReadonlySet<string> = new Set([
  "id",
  "request",
  "__expectedVersion",
  "repository",
  "aggregate",
  "result",
  "currentUser",
  "currentUserAccessor",
  "auditRecords",
  "__before",
  "__after",
]);
const FIND_METHOD_NAMES: ReadonlySet<string> = new Set(["repository", "found", "result"]);
const PAGED_FIND_METHOD_NAMES: ReadonlySet<string> = new Set([
  ...FIND_METHOD_NAMES,
  "page",
  "pageSize",
  "sort",
  "dir",
]);

export interface ServiceCtx {
  basePkg: string;
  pkg: string;
  entityPkg: string;
  domainRepoPkg: string;
  /** The repository-interface package of any aggregate of the context — for
   *  the repositories an in-app `exists` gate reads through. */
  repoPkgOf?: (aggregate: string) => string;
  /** auth: required + system user block — gates currentUser threading. */
  authed?: boolean;
  /** Declared `user { … }` field names, in declaration order — the shape the
   *  audit `actor` records (RS-45).  Empty without auth. */
  userFields?: readonly string[];
  /** The enclosing context — resolves exception-less return unions. */
  boundedContext: EnrichedBoundedContextIR;
  /** Strongly-typed id class (default `<Agg>Id`); a TPH concrete passes
   *  its base's `<Base>Id` (the shared single-table key). */
  idClass?: string;
  /** Event-sourced create-input override: the `create` action's params. */
  esCreateParams?: readonly ParamIR[];
}

const NULL_NODE = javaRef("tools.jackson.databind.node", "NullNode");
const OFFSET_DATE_TIME = javaRef("java.time", "OffsetDateTime");

const effOptional = (t: TypeIR, optional: boolean): TypeIR =>
  optional && t.kind !== "optional" ? { kind: "optional", inner: t } : t;

/** The domain value a create request's field converts to, read off
 *  `<receiver>.<field>()`.  The derived service and an explicit route that
 *  carries the same request convert alike. */
export function createFieldValue(
  f: { name: string; type: TypeIR; optional?: boolean; default?: FieldIR["default"] },
  receiver: string,
  esCreate: boolean,
): string {
  const raw = `${receiver}.${DOMAIN_NAMES.java.prop(f.name)}()`;
  // A create-input field with a declared default (`field: T = <expr>`) is
  // boxed/nullable in the request record (see dto.ts): an omitted key arrives
  // null, so materialize the declared default here — parity with node/python
  // (RS-6 / RST-10).  Fields without a default keep their existing mapping.
  const dflt = esCreate ? undefined : f.default;
  // A SERVER-SOURCED default (`now()`, `currentUser.*`) is supplied here, at
  // the request boundary, because that is where the clock and the principal
  // are — it is not a construction rule the domain could apply.
  if (dflt && isServerSourcedDefault(dflt)) {
    return `${raw} != null ? ${wireToDomain(f.type, raw, `/${f.name}`)} : ${renderJavaExpr(dflt)}`;
  }
  // Every OTHER default belongs to the factory (`javaFactoryDefault` in
  // emit/entity.ts), which reads `null` as "the caller omitted this".  The
  // service deliberately does NOT coalesce as well: restating one rule in two
  // places is what produces cross-backend default drift.  So an omittable
  // input passes straight through, null and all.
  if (!esCreate && !isRequiredCreateInput(f as FieldIR)) {
    return wireToDomain(effOptional(f.type, true), raw, `/${f.name}`);
  }
  return wireToDomain(effOptional(f.type, !!f.optional), raw, `/${f.name}`);
}

/** The domain value an operation request's parameter converts to, read off
 *  `<receiver>.<param>()`.  A merge-patch update (RS-47): an absent key reads
 *  null, so a required field converts only when carried. */
export function operationParamValue(
  op: OperationIR,
  p: OperationIR["params"][number],
  receiver: string,
): string {
  const raw = `${receiver}.${DOMAIN_NAMES.java.prop(p.name)}()`;
  const parsed = wireToDomain(p.type, raw, `/${p.name}`);
  return isMergePatchUpdate(op) && p.type.kind !== "optional" && parsed !== raw
    ? `${raw} == null ? null : ${parsed}`
    : parsed;
}

export function renderJavaService(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  voLookup: ReadonlyMap<string, readonly FieldIR[]>,
  ctx: ServiceCtx,
): string {
  const imports = new Set<string>(["java.util.List"]);
  const idClass = ctx.idClass ?? javaProjectRef(`${agg.name}Id`);
  // When the context has channel-routed subscriptions, drained domain events
  // are published to the in-process bus (Spring ApplicationEventPublisher →
  // the `<Ctx>EventListener`'s @EventListener handlers) instead of just logged.
  // No subscriptions ⇒ the log-only path stays byte-identical.
  // Domain events raised by an aggregate are ALWAYS published through Spring's
  // ApplicationEventPublisher — uniform with .NET (every repository dispatches
  // through `IDomainEventDispatcher`, Noop when unsubscribed) and Hono/Python/
  // Elixir (which always route through the in-process dispatcher).  Gating the
  // publish on "this context has a subscriber" silently DROPPED an event whose
  // context had none (audit §S5c: Java's `publishEvents` only logged, so e.g.
  // `BuildPromoted` never reached the bus).  Publishing with no listener is a
  // harmless no-op (the framework always provides the publisher) and keeps the
  // dispatch seam ready for an out-of-process relay (the outbox upgrade path).
  const dispatches = true;
  const createInputs = createInputFields(agg);
  // A `mask unless` aggregate projects RESPONSE reads through the redacting
  // `fromMasked` mapper (authorization.md §5); audit before/after snapshots keep
  // the unmasked `from`.  Byte-identical (`from`) when no field is masked.
  const respFrom = aggregateWireMasked(agg) ? "fromMasked" : "from";

  // --- create -----------------------------------------------------------------
  // Event-sourced aggregates are constructible through their `create`
  // action's params (the command shape) instead of the field set.
  const createParams: readonly { name: string; type: TypeIR; optional?: boolean }[] =
    ctx.esCreateParams ?? createInputs;
  for (const f of createParams) collectWireToDomainImports(f.type, imports, ctx.basePkg);
  const createLocals = javaLocals(
    createParams.map((f) => f.name),
    CREATE_METHOD_NAMES,
  );
  const createLets = createParams.map((f) => {
    const local = localOf(createLocals, f.name);
    return `        var ${local} = ${createFieldValue(f as FieldIR, "request", !!ctx.esCreateParams)};`;
  });
  const createArgs = createParams.map((f) => localOf(createLocals, f.name)).join(", ");
  // A `currentUser.*` create-field default coalesces to the ambient principal
  // (`... : currentUser.<claim>()`), so the create method needs `currentUser`
  // bound off the accessor — the same binding the operations use.  (A bare
  // `now()` default renders `Instant.now()` and needs nothing.)
  const createDefaultUsesUser =
    !!ctx.authed &&
    !ctx.esCreateParams &&
    createParams.some((f) => {
      const dflt = (f as FieldIR).default;
      return dflt !== undefined && isServerSourcedDefault(dflt) && exprUsesCurrentUser(dflt);
    });
  // Lifecycle stamps (audit / softDelete) are persist-time on Java: the entity
  // carries Spring Data JPA auditing annotations (@CreatedDate / @CreatedBy /
  // @LastModifiedDate / @LastModifiedBy) filled by the AuditingEntityListener
  // at flush — there is no service call site (the §5 dedup move).  The
  // JpaAuditingConfig's AuditorAware<UUID> supplies the principal for
  // @CreatedBy / @LastModifiedBy, so the service does not thread currentUser
  // for stamping.  See §5c of https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/capability-stamp-dedup-simulation.md.
  // Audited lifecycle (audit-and-logging.md): the route-driving create / the
  // canonical destroy stage an audit_records row in the SAME @Transactional
  // method as the save / delete.  The route-driving create is the ES `create`
  // for an event-sourced aggregate, else the canonical create.
  const createAction = agg.persistedAs === "eventLog" ? agg.creates?.[0] : canonicalCreate(agg);
  // See the call site below: document roots stamp explicitly.
  const docClaimCreateStamps =
    agg.savingShape === "document" &&
    agg.persistedAs !== "eventLog" &&
    hookStampsFor(agg, "create").length > 0;
  const auditCreate = commandAudited(createAction);
  const auditDestroy = commandAudited(canonicalDestroy(agg));
  // create: before is JSON null (NullNode → the `null` token, satisfying the
  // NOT NULL jsonb column), after is the freshly-created wire snapshot, keyed by
  // the generated id; actor + correlation/scope/parent ids from RequestContext.
  // `after` is projected from the instance `save` RETURNS, not the one passed
  // in.  An assigned-id entity is not "new" to Spring Data, so `save` MERGES:
  // the AuditingEntityListener stamps the managed copy it returns, and the
  // instance handed in keeps null @CreatedDate / @CreatedBy — projecting it
  // NPEs on the first stamp read and the audited create answers 500.
  const createAuditLines = auditCreate
    ? [
        `        var __after = ${agg.name}Response.from(__saved);`,
        `        auditRecords.save(new AuditRecord(`,
        `            ${J.UUID}.randomUUID().toString(),`,
        `            ${JSON.stringify(`create${agg.name}`)},`,
        `            "create",`,
        `            ${JSON.stringify(agg.name)},`,
        `            aggregate.id().value().toString(),`,
        `            ${ctx.authed ? "auditActor()" : "null"},`,
        `            ${NULL_NODE}.getInstance(),`,
        `            __after,`,
        `            ${OFFSET_DATE_TIME}.now(),`,
        `            "ok",`,
        `            RequestContext.correlationId(),`,
        `            RequestContext.scopeId(),`,
        `            RequestContext.parentId()));`,
        `        StructuredLog.event(${javaLogEvent("auditRecorded")}, "action", "create", "target", ${JSON.stringify(agg.name)}, "actor", RequestContext.actorId());`,
      ]
    : [];
  // --- the canonical create / destroy authorization gate ----------------------
  // It lands in the SERVICE for the same reason the operation gate does
  // (op-gates.ts): the create gate belongs beside the factory call, and the
  // destroy gate needs the aggregate the service loads.  The controller is a
  // thin dispatch that holds neither.
  const existsReads = existsReadAggregates(agg);
  const createGates = ladderGates(createLadder(canonicalCreate(agg)), "requires");
  const createGateReadsParams = createGates.some((g) => {
    let reads = false;
    walkExprDeep(g.expr, (x) => {
      if (x.kind === "ref" && x.refKind === "param") reads = true;
    });
    return reads;
  });
  const forbidden = javaRef(kernelPkg(ctx.basePkg), "ForbiddenException");
  /** One line per lifecycle `requires`.  `thisName` is undefined for a create
   *  (no instance exists yet — the guard reads the principal only) and the
   *  loaded local for a destroy.  The gate's own expression imports are
   *  collected here: this file emits it, so this file owns them (a tsc-green
   *  emitter can still emit Java that doesn't compile). */
  const lifecycleGateLines = (
    gates: readonly RequiresStmtIR[],
    thisName?: string,
    locals?: ReadonlyMap<string, string>,
  ): readonly string[] =>
    gates.map((g) => {
      // No `thisName` for a create: the guard reads the principal only, so
      // there is nothing to name the (nonexistent) receiver after.  A param
      // ref reads the (possibly collision-renamed) local.
      const paramExpr = locals ? (n: string) => locals.get(n) : undefined;
      return `        if (!(${renderJavaExpr(
        g.expr,
        thisName
          ? { thisName, accessorProps: true, paramExpr }
          : paramExpr
            ? { thisName: "this", paramExpr }
            : undefined,
      )})) throw new ${forbidden}(${JSON.stringify(`Forbidden: ${g.source}`)});`;
    });
  const createLines = emitsRestCreate(agg)
    ? [
        `    public ${idClass} create${agg.name}(Create${agg.name}Request request) {`,
        createDefaultUsesUser || lifecycleGatesUseCurrentUser(canonicalCreate(agg))
          ? `        var currentUser = currentUserAccessor.user();`
          : null,
        // BEFORE the factory: a denied create constructs nothing, saves
        // nothing, and stages no audit row.  A gate reading a create argument
        // runs after the input locals it reads; any other runs first, so a
        // denied caller is refused before the body is converted.
        ...(createGateReadsParams
          ? [...createLets, ...lifecycleGateLines(createGates, undefined, createLocals)]
          : [...lifecycleGateLines(createGates, undefined, createLocals), ...createLets]),
        `        var aggregate = ${javaProjectRef(agg.name)}.create(${createArgs});`,
        // A DOCUMENT root is a plain POJO with no JPA persistence context, so
        // its claim stamps (`tenantOwned`'s tenantId) cannot ride an
        // @PrePersist hook — entity.ts emits them as a plain `_stampOnCreate()`
        // and the call belongs here, mirroring python's route calling
        // `_stamp_on_create`.  Both halves read `hookStampsFor` so a method
        // without a caller (stamps nothing) or a caller without a method (does
        // not compile) cannot drift apart (§89).
        docClaimCreateStamps ? `        aggregate._stampOnCreate();` : null,
        // The audited create snapshots the instance the repository SAVED, not
        // the one it was handed: JPA's `save` of an assigned-id entity merges a
        // managed copy, and only that copy carries the persist-time stamps
        // (`@CreatedDate` / `@LastModifiedDate`) — projecting the un-stamped
        // original dereferenced a null stamp.  Events stay on `aggregate`.
        auditCreate
          ? `        var __saved = repository.save(aggregate);`
          : `        repository.save(aggregate);`,
        ...createAuditLines,
        `        publishEvents(aggregate);`,
        `        return aggregate.id();`,
        `    }`,
        ``,
      ].filter((l): l is string => l !== null)
    : [];

  // --- reads -------------------------------------------------------------------
  const readLines = [
    `    @Transactional(readOnly = true)`,
    `    public ${agg.name}Response get${agg.name}ById(${idClass} id) {`,
    // RS-27 — this returned `null` and the controller turned that into
    // `ResponseEntity.notFound().build()`: Spring's OWN bare 404, an EMPTY body
    // that never reaches the `@ExceptionHandler(AggregateNotFoundException)`
    // arm every other java 404 goes through.  So the one route that reads by id
    // answered a different envelope from the rest of the same service — the
    // identical bypass node and .NET had.
    //
    // Thrown HERE rather than at the controller so the read stays READ-SCOPED:
    // `repository.getById` would have been the obvious shared producer, but it
    // deliberately loads through `findByIdForWrite` when a write scope is
    // narrower, which would 404 rows the caller may legitimately read.
    `        return repository.findById(id).map(${agg.name}Response::${respFrom})`,
    `            .orElseThrow(() -> ${javaNotFoundThrow(agg.name)});`,
    `    }`,
    ``,
    ...(isPagedAutoAll(repo)
      ? [
          // Paged relational findAll (M-T2.6): delegate to the repository's
          // bounded `findAllPaged` and map each page item to its response DTO.
          `    @Transactional(readOnly = true)`,
          `    public Paged<${agg.name}Response> all${agg.name}(int page, int pageSize, String sort, String dir) {`,
          `        var result = repository.findAllPaged(page, pageSize, sort, dir);`,
          `        return new Paged<>(result.items().stream().map(${agg.name}Response::${respFrom}).toList(),`,
          `            result.page(), result.pageSize(), result.total(), result.totalPages());`,
          `    }`,
          ``,
        ]
      : [
          `    @Transactional(readOnly = true)`,
          `    public List<${agg.name}Response> all${agg.name}() {`,
          `        return repository.findAll().stream().map(${agg.name}Response::${respFrom}).toList();`,
          `    }`,
          ``,
        ]),
  ];
  // Entity history (docs/audit.md §3) — `GET /{id}/history`, served from
  // `audit_records`.  The gate lives on the controller (403 before any query);
  // this is guard (2) reachability + guard (3) the per-caller mask.
  const historyFind = javaHistoryFind(repo);
  const historyLines = historyFind ? renderJavaHistoryServiceMethod(agg, idClass) : [];
  const historyMapperLines = historyFind
    ? renderJavaHistoryMapper(ctx.boundedContext.payloads, agg)
    : [];
  // A masked aggregate's mapper reads the ambient principal off the STATIC
  // accessor (fail-closed) — the same binding `<Agg>Response.fromMasked` uses,
  // so it needs the `User` / `CurrentUserAccessor` imports even when nothing
  // else on this service threads a principal.
  const historyMasks =
    !!historyFind && maskedHistoryFields(ctx.boundedContext.payloads, agg).length > 0;
  // …and the mask predicates' OWN expression imports, on the same rule as the
  // `when` / `requires` gates above: `renderJavaHistoryMapper` renders those
  // predicates INTO THIS FILE (the mapper is a private static on the service),
  // so `Objects.equals` / `Pattern.compile` / `BigDecimal` / `Instant` must be
  // imported here — nothing else scans a history mask predicate.
  // RS-27 — every service throws it from the by-id read now, so the import is
  // unconditional rather than history-gated.
  imports.add(`${kernelPkg(ctx.basePkg)}.AggregateNotFoundException`);
  const findLines = declaredFinds(repo)
    .map((f) => domainFindShape(f, agg.name))
    .flatMap((f) => {
      const findLocals = javaLocals(
        f.params.map((p) => p.name),
        isPagedFind(f) ? PAGED_FIND_METHOD_NAMES : FIND_METHOD_NAMES,
      );
      const params = f.params
        .map((p) => `${renderJavaType(p.type)} ${localOf(findLocals, p.name)}`)
        .join(", ");
      const args = f.params.map((p) => localOf(findLocals, p.name)).join(", ");
      // Finder params are DOMAIN-typed (`renderJavaType`) and passed straight
      // through to the repository — collect the domain-type import (BigDecimal
      // for decimal, UUID for a bare guid, …) to match the rendered signature,
      // not the wire→domain collector (which only covers money/datetime).
      if (isPagedFind(f)) {
        const pagedParams = [params, "int page, int pageSize, String sort, String dir"]
          .filter(Boolean)
          .join(", ");
        const pagedArgs = [args, "page, pageSize, sort, dir"].filter(Boolean).join(", ");
        return [
          `    @Transactional(readOnly = true)`,
          `    public Paged<${agg.name}Response> ${DOMAIN_NAMES.java.op(f.name)}(${pagedParams}) {`,
          `        var result = repository.${DOMAIN_NAMES.java.op(f.name)}(${pagedArgs});`,
          `        return new Paged<>(result.items().stream().map(${agg.name}Response::${respFrom}).toList(),`,
          `            result.page(), result.pageSize(), result.total(), result.totalPages());`,
          `    }`,
          ``,
        ];
      }
      if (f.returnType.kind !== "array") {
        return [
          `    @Transactional(readOnly = true)`,
          `    public ${agg.name}Response ${DOMAIN_NAMES.java.op(f.name)}(${params}) {`,
          `        var found = repository.${DOMAIN_NAMES.java.op(f.name)}(${args});`,
          `        return found == null ? null : ${agg.name}Response.${respFrom}(found);`,
          `    }`,
          ``,
        ];
      }
      return [
        `    @Transactional(readOnly = true)`,
        `    public List<${agg.name}Response> ${DOMAIN_NAMES.java.op(f.name)}(${params}) {`,
        `        return repository.${DOMAIN_NAMES.java.op(f.name)}(${args}).stream().map(${agg.name}Response::${respFrom}).toList();`,
        `    }`,
        ``,
      ];
    });

  // --- operations ----------------------------------------------------------------
  // `when` canCommand state gate (criterion.md, use site 2): load the
  // aggregate, evaluate the predicate over its current state, and throw
  // DisallowedException (→ 409) before mutating.  The predicate reads the
  // loaded entity through its record-style accessors (`aggregate.status()`),
  // enum values resolving to `<Enum>.<Value>` — the same expression the
  // can_<op> companion returns.
  const gatedOps = agg.operations.filter((op) => op.visibility === "public" && !!op.when);
  // …and the predicate's OWN imports, exactly as the hoisted `requires` gate
  // below collects its own (audit A17): the state gate renders here and in the
  // `can_<op>` companion, so `Objects.equals` / `Pattern.compile` / `Instant`
  // must be imported by THIS file — nothing else scans `op.when`.
  // The 403 the hoisted `requires` gate throws now lives HERE rather than in
  // the entity (op-gates.ts), so the service pulls the exception in.
  /** The hoisted authorization gate — the leading run of `requires` statements,
   *  evaluated by the SERVICE rather than the aggregate (op-gates.ts).
   *
   *  Emitted post-load (so a row-aware term reads the loaded `aggregate`) and
   *  BEFORE the `when` state gate: 403 precedes 409, so an unauthorized caller
   *  never learns the row's state.  Operation params need no remapping here —
   *  the service already binds each one as a `var <name> = …` local above. */
  const requiresGateLines = (
    op: (typeof agg.operations)[number],
    locals: ReadonlyMap<string, string>,
    which: "row-free" | "row-reading" = "row-reading",
    paramOverride?: (name: string) => string | undefined,
  ): string[] =>
    // The gate ladder (`ir/plan/gate-ladder.ts`): a gate that reads no row
    // runs before the load, one that reads the row after it.
    ladderGates(
      operationLadder(op, { readsIfMatch: false }),
      which === "row-reading" ? "row-requires" : "requires",
    ).map((g) => {
      // The gate's own expression imports (`java.util.Objects` for a string
      // comparison, enum/id types, …) are collected HERE, since the gate lives
      // in this file rather than the ENTITY's `collectJavaStmtImports` sweep
      // over `op.statements` — a `tsc`-green emitter can still emit Java that
      // doesn't compile.
      const pred = renderJavaExpr(g.expr, {
        thisName: "aggregate",
        accessorProps: true,
        paramExpr: paramOverride ?? ((n) => locals.get(n)),
      });
      // A merge-patch update's mask write gate runs only when the body carries
      // the masked key (an absent key keeps the stored value).
      const present = maskWritePresenceParam(op, g);
      const cond = present ? `request.has(${JSON.stringify(present)}) && !(${pred})` : `!(${pred})`;
      return `        if (${cond}) throw new ${forbidden}(${JSON.stringify(`Forbidden: ${g.source}`)});`;
    });
  const whenGateLine = (
    op: (typeof agg.operations)[number],
    locals: ReadonlyMap<string, string>,
  ): string | null =>
    op.when
      ? `        if (!(${renderJavaExpr(op.when, { thisName: "aggregate", accessorProps: true, paramExpr: (n) => locals.get(n) })})) throw new ${javaRef(kernelPkg(ctx.basePkg), "DisallowedException")}(${JSON.stringify(disallowedDetail(op.name, agg.name))});`
      : null;
  const anyOpUsesUser =
    !!ctx.authed &&
    agg.operations.some(
      (op) =>
        op.visibility === "public" &&
        (operationUsesCurrentUser(op) || operationGatesUseCurrentUser(op)),
    );
  // Audit: any audited COMMAND ACTION — public operation OR lifecycle
  // create/destroy — needs the AuditRecordRepository injected + the
  // OffsetDateTime / UUID / RequestContext imports.  Lifecycle audit also pulls
  // in Jackson's NullNode for the JSON-null side of the before/after asymmetry.
  const anyOpAudited = agg.operations.some(
    (op) => op.visibility === "public" && commandAudited(op),
  );
  const anyLifecycleAudited = auditCreate || auditDestroy;
  const anyAudited = anyOpAudited || anyLifecycleAudited;
  // The audit row's `actor` (RS-45): the principal's DECLARED `user { … }`
  // shape by declared name — the `/auth/me` projection — or null.  Handing
  // Jackson the `User` record instead let its introspection decide the keys.
  const auditActorLines =
    anyAudited && ctx.authed
      ? [
          `    private java.util.Map<String, Object> auditActor() {`,
          `        var user = currentUserAccessor.user();`,
          `        if (user == null) {`,
          `            return null;`,
          `        }`,
          `        var actor = new java.util.LinkedHashMap<String, Object>();`,
          ...(ctx.userFields ?? []).map(
            (f) => `        actor.put(${JSON.stringify(f)}, user.${DOMAIN_NAMES.java.prop(f)}());`,
          ),
          `        return actor;`,
          `    }`,
          ``,
        ]
      : [];
  // The audit-record actor reads `currentUserAccessor.user()` on an authed
  // system even when no operation otherwise uses the current user, so the
  // accessor must be injected whenever audit + auth are both present — not only
  // when `anyOpUsesUser`, or the audit call references an uninjected field.
  const needsUserAccessor =
    anyOpUsesUser ||
    (anyAudited && !!ctx.authed) ||
    createDefaultUsesUser ||
    // A canonical create/destroy gate reading `currentUser` binds it off the
    // accessor, so the accessor must be injected — otherwise the emitted method
    // references an uninjected field.
    lifecycleGatesUseCurrentUser(canonicalCreate(agg)) ||
    lifecycleGatesUseCurrentUser(canonicalDestroy(agg));
  // Optimistic concurrency: an operation threads the client's expected version
  // from the `If-Match` request header (think-time CAS) exactly where the
  // `checksVersion` fact says `if-match`.  When supplied and it disagrees with
  // the freshly-loaded aggregate's counter, we raise
  // ObjectOptimisticLockingFailureException up-front — the same exception the
  // repository's guarded version bump raises when it matches zero rows
  // (write-time CAS, emit/repository.ts) — so both surface through the
  // ApiExceptionAdvice 409 arm.  Other operations thread nothing and stay
  // byte-identical.
  const ifMatchParam = (op: OperationIR): string =>
    readsIfMatch(operationVersionCheck(agg, op)) ? ", Integer __expectedVersion" : "";
  // A save-time precondition compares the client's tag against the stored row
  // inside the guarded write itself, so the tag is handed to the repository
  // instead of being compared with the loaded handle here.
  const tokenCompared = (check: VersionCheck): boolean =>
    readsIfMatch(check) && check.checksVersion !== "none" && check.guard === "save-precondition";
  const ifMatchGuardFor = (op: OperationIR): string | null =>
    readsIfMatch(operationVersionCheck(agg, op)) && !tokenCompared(operationVersionCheck(agg, op))
      ? `        if (__expectedVersion != null && aggregate.${ROW_VERSION_FIELD}() != __expectedVersion) throw new ${javaRef("org.springframework.orm", "ObjectOptimisticLockingFailureException")}(${javaProjectRef(agg.name)}.class, id.value());`
      : null;
  const saveCall = (op: OperationIR): string =>
    tokenCompared(operationVersionCheck(agg, op))
      ? "repository.save(aggregate, __expectedVersion);"
      : "repository.save(aggregate);";
  const unionReturnNames = new Set<string>();
  const opLines = agg.operations
    .filter((op) => op.visibility === "public")
    .flatMap((op) => {
      const hasParams = op.params.length > 0;
      const reqType = `${DOMAIN_NAMES.java.type(operationNameOf(ctx.boundedContext?.payloads ?? [], agg, op.name))}Request`;
      const paramSig =
        (hasParams ? `${idClass} id, ${reqType} request` : `${idClass} id`) + ifMatchParam(op);
      const opLocals = javaLocals(
        op.params.map((p) => p.name),
        OPERATION_METHOD_NAMES,
      );
      // A merge-patch update (RS-47): an absent key reads null, so a required
      // field converts only when carried, and the call passes the stored value
      // for every key outside `request.has(...)`.
      const patch = isMergePatchUpdate(op);
      const letValue = (p: (typeof op.params)[number]): string =>
        operationParamValue(op, p, "request");
      const lets = op.params.map(
        (p) => `        var ${localOf(opLocals, p.name)} = ${letValue(p)};`,
      );
      // The row-free gates run before the params are parsed (the gate ladder),
      // so an operation parameter they read is converted in place.
      const rowFreeGateLines = requiresGateLines(op, opLocals, "row-free", (n) => {
        const p = op.params.find((q) => q.name === n);
        return p ? `(${letValue(p)})` : undefined;
      });
      for (const p of op.params) collectWireToDomainImports(p.type, imports, ctx.basePkg);
      const usesUser =
        !!ctx.authed && (operationBodyUsesCurrentUser(op) || operationGatesUseCurrentUser(op));
      // Only what REMAINS of the body still takes the trailing argument.
      const passUser = !!ctx.authed && operationBodyUsesCurrentUser(op);
      // The value the call passes, which a post-load gate reads too: on a
      // merge-patch update, the stored value for a key the body left out.
      const argOf = (p: (typeof op.params)[number]): string =>
        patch
          ? `request.has(${JSON.stringify(p.name)}) ? ${localOf(opLocals, p.name)} : aggregate.${DOMAIN_NAMES.java.prop(p.name)}()`
          : localOf(opLocals, p.name);
      const rowGateLines = requiresGateLines(
        op,
        opLocals,
        "row-reading",
        patch
          ? (n) => {
              const p = op.params.find((q) => q.name === n);
              return p ? `(${argOf(p)})` : undefined;
            }
          : undefined,
      );
      const args = [...op.params.map(argOf), ...(passUser ? ["currentUser"] : [])].join(", ");
      if (op.extern) {
        // Extern op (extern-domain-extension-point.md §3a): the op is a
        // real aggregate method now — it runs its preconditions, delegates to the
        // co-located scaffold-once `<Agg>Extern` hook, and re-asserts invariants
        // internally (all inside `aggregate.<op>(...)`).  The service just loads,
        // guards, calls, saves, drains — identical to a plain void operation; the
        // injected handler + `ExternHandlerException` wrap are gone.
        return [
          `    public void ${DOMAIN_NAMES.java.op(op.name)}(${paramSig}) {`,
          usesUser ? `        var currentUser = currentUserAccessor.user();` : null,
          ...rowFreeGateLines,
          ...lets,
          `        var aggregate = repository.getById(id);`,
          ...rowGateLines,
          ifMatchGuardFor(op),
          whenGateLine(op, opLocals),
          `        aggregate.${DOMAIN_NAMES.java.op(op.name)}(${args});`,
          `        ${saveCall(op)}`,
          `        publishEvents(aggregate);`,
          `    }`,
          ``,
        ].filter((l): l is string => l !== null);
      }
      // Exception-less return: the aggregate produces a tagged domain
      // union — capture, save, return (the controller owns the wire /
      // ProblemDetail translation).
      const spec = returnUnionSpec(op, ctx.boundedContext);
      if (spec) unionReturnNames.add(spec.name);
      // Scalar (non-union) return (BUG-003): the aggregate method returns a
      // domain-typed value; the service converts it to wire and returns it (the
      // controller wraps it in `ResponseEntity.ok`).  Void ops (no returnType)
      // stay `void` + discard.
      const scalarReturn = !spec && !!op.returnType;
      const returnsValue = !!spec || scalarReturn;
      const retType = spec
        ? spec.name
        : scalarReturn
          ? wireJavaType(op.returnType!, "Response")
          : "void";
      // Per-operation audit (audit-and-logging.md): an `audited` op records a
      // who/what/when + before/after wire snapshot.  before/after are the
      // aggregate's wire projection either side of the mutation; the record is
      // persisted INSIDE this @Transactional method (same txn as the state
      // change) via the injected AuditRecordRepository.  The actor / correlation
      // / scope / parent ids are stamped from the ambient RequestContext.
      const audited = commandAudited(op);
      // An error variant leaves no trace (D-FAILURE-MODEL): it returns before
      // the save, the audit row and the event drain, and marks the transaction
      // rollback-only — the loaded aggregate is a managed entity, so a plain
      // return would still flush its mutated fields at commit.
      const errorArms = spec ? spec.arms.filter((a) => a.isError) : [];
      const hostArm = spec?.arms.find((a) => a.tag === agg.name && !a.isError);
      const errorGuard =
        errorArms.length > 0
          ? [
              `        if (${errorArms
                .map((a) => `result instanceof ${ctx.entityPkg}.${spec!.name}_${a.tag}`)
                .join(" || ")}) {`,
              `            org.springframework.transaction.interceptor.TransactionAspectSupport.currentTransactionStatus().setRollbackOnly();`,
              `            return result;`,
              `        }`,
            ]
          : [];
      return [
        `    public ${retType} ${DOMAIN_NAMES.java.op(op.name)}(${paramSig}) {`,
        usesUser ? `        var currentUser = currentUserAccessor.user();` : null,
        ...rowFreeGateLines,
        ...lets,
        `        var aggregate = repository.getById(id);`,
        ...rowGateLines,
        ifMatchGuardFor(op),
        whenGateLine(op, opLocals),
        audited ? `        var __before = ${agg.name}Response.from(aggregate);` : null,
        returnsValue
          ? `        var result = aggregate.${DOMAIN_NAMES.java.op(op.name)}(${args});`
          : `        aggregate.${DOMAIN_NAMES.java.op(op.name)}(${args});`,
        ...errorGuard,
        `        ${saveCall(op)}`,
        audited ? `        var __after = ${agg.name}Response.from(aggregate);` : null,
        audited ? `        auditRecords.save(new AuditRecord(` : null,
        audited ? `            ${J.UUID}.randomUUID().toString(),` : null,
        audited ? `            ${JSON.stringify(`${op.name}${agg.name}`)},` : null,
        audited ? `            ${JSON.stringify(op.name)},` : null,
        audited ? `            ${JSON.stringify(agg.name)},` : null,
        audited ? `            id.value().toString(),` : null,
        audited ? `            ${ctx.authed ? "auditActor()" : "null"},` : null,
        audited ? `            __before,` : null,
        audited ? `            __after,` : null,
        audited ? `            ${OFFSET_DATE_TIME}.now(),` : null,
        audited ? `            "ok",` : null,
        audited ? `            RequestContext.correlationId(),` : null,
        audited ? `            RequestContext.scopeId(),` : null,
        audited ? `            RequestContext.parentId()));` : null,
        audited
          ? `        StructuredLog.event(${javaLogEvent("auditRecorded")}, "action", ${JSON.stringify(op.name)}, "target", ${JSON.stringify(agg.name)}, "actor", RequestContext.actorId());`
          : null,
        `        publishEvents(aggregate);`,
        // The aggregate's own arm (`return this`) is rebuilt after the save,
        // so it carries the version the save advanced to.
        ...(spec && hostArm
          ? [
              `        if (result instanceof ${ctx.entityPkg}.${spec.name}_${hostArm.tag}) result = new ${ctx.entityPkg}.${spec.name}_${hostArm.tag}(${
                hostArm.member.shape === "record"
                  ? hostArm.member.fields
                      .map((f) => `aggregate.${DOMAIN_NAMES.java.prop(f.name)}()`)
                      .join(", ")
                  : ""
              });`,
            ]
          : []),
        spec
          ? `        return result;`
          : scalarReturn
            ? `        return ${domainToWire(op.returnType!, "result")};`
            : null,
        `    }`,
        ``,
      ].filter((l): l is string => l !== null);
    });

  // --- destroy (lifecycle) ----------------------------------------------------------
  // Audited destroy: snapshot the loaded wire shape, persist the audit row
  // (before = the last snapshot, after = JSON null via NullNode → satisfies the
  // NOT NULL jsonb column), THEN hard-delete — all in this @Transactional method
  // so the audit insert + the delete commit or roll back together.
  const destroyReadsIfMatch = readsIfMatch(destroyVersionCheck(agg));
  const destroyLines =
    (agg.destroys?.length ?? 0) > 0
      ? [
          `    public void destroy${agg.name}(${idClass} id${destroyReadsIfMatch ? ", Integer __expectedVersion" : ""}) {`,
          ...(lifecycleGatesUseCurrentUser(canonicalDestroy(agg))
            ? [`        var currentUser = currentUserAccessor.user();`]
            : []),
          // The gates in ladder order (`destroyLadder`): one that reads no row
          // refuses before the load, so a missing id answers the refused
          // caller's 403; one that reads the row runs after it.  Every gate
          // runs BEFORE the audit row is staged, so a denied delete records
          // nothing.  `aggregate` is bound regardless — the delete needs it.
          ...destroyLadder(canonicalDestroy(agg), { readsIfMatch: false }).flatMap((step) =>
            step.step === "requires"
              ? lifecycleGateLines([step.gate])
              : step.step === "row-requires"
                ? lifecycleGateLines([step.gate], "aggregate")
                : step.step === "load"
                  ? [`        var aggregate = repository.getById(id);`]
                  : [],
          ),
          // The row's `If-Match` precondition, like a named operation's: a stale
          // tag raises the exception the repository's guarded save raises (409).
          ...(destroyReadsIfMatch && !tokenCompared(destroyVersionCheck(agg))
            ? [
                `        if (__expectedVersion != null && aggregate.${ROW_VERSION_FIELD}() != __expectedVersion) throw new ${javaRef("org.springframework.orm", "ObjectOptimisticLockingFailureException")}(${javaProjectRef(agg.name)}.class, id.value());`,
              ]
            : []),
          ...(auditDestroy
            ? [
                `        var __before = ${agg.name}Response.from(aggregate);`,
                `        auditRecords.save(new AuditRecord(`,
                `            ${J.UUID}.randomUUID().toString(),`,
                `            ${JSON.stringify(`destroy${agg.name}`)},`,
                `            "destroy",`,
                `            ${JSON.stringify(agg.name)},`,
                `            id.value().toString(),`,
                `            ${ctx.authed ? "auditActor()" : "null"},`,
                `            __before,`,
                `            ${NULL_NODE}.getInstance(),`,
                `            ${OFFSET_DATE_TIME}.now(),`,
                `            "ok",`,
                `            RequestContext.correlationId(),`,
                `            RequestContext.scopeId(),`,
                `            RequestContext.parentId()));`,
                `        StructuredLog.event(${javaLogEvent("auditRecorded")}, "action", "destroy", "target", ${JSON.stringify(agg.name)}, "actor", RequestContext.actorId());`,
              ]
            : []),
          tokenCompared(destroyVersionCheck(agg))
            ? `        repository.delete(aggregate, __expectedVersion);`
            : `        repository.delete(aggregate);`,
          `    }`,
          ``,
        ]
      : [];

  // --- VO request mappers --------------------------------------------------------
  const voNames = new Set<string>();
  for (const f of createInputs) collectVoNames(f.type, voNames, voLookup);
  for (const op of agg.operations)
    for (const p of op.params) collectVoNames(p.type, voNames, voLookup);
  const voMappers = [...voNames].sort().flatMap((vo) => {
    const fields = voLookup.get(vo) ?? [];
    const args = fields
      .map((f) =>
        wireToDomain(
          effOptional(f.type, f.optional),
          `request.${DOMAIN_NAMES.java.prop(f.name)}()`,
          `/${f.name}`,
          undefined,
          "pointer",
        ),
      )
      .join(", ");
    for (const f of fields) collectWireToDomainImports(f.type, imports, ctx.basePkg);
    return [
      `    private static ${javaProjectRef(vo, "valueobject")} to${vo}(${vo}Request request, String pointer) {`,
      `        return new ${javaProjectRef(vo, "valueobject")}(${args});`,
      `    }`,
      ``,
    ];
  });

  // --- can_<op> companions ---------------------------------------------------------
  // The side-effect-free twin of each `when`-gated op: load the aggregate and
  // return the predicate verbatim (the controller wraps it in `CanResponse`),
  // so a UI can enable/disable the action without invoking it.
  // It runs the operation's gate ladder (ir/plan/gate-ladder.ts) without a
  // body: a gate that reads no row answers `false` before the load, the load is
  // 404 like `GET /{id}`, a row-reading gate answers `false`, then the `when`.
  // A gate that reads an operation parameter cannot be decided without a body:
  // the probe answers `false` for it, after the load so a missing row is still
  // 404.
  const canLines = gatedOps.filter(isPermissionQueryOp).flatMap((op) => {
    const ladder = canOpLadder(op);
    const undecidable = probeUndecided(ladder);
    const gateLines = (which: "row-free" | "row-reading"): string[] =>
      ladderGates(ladder, which === "row-reading" ? "row-requires" : "requires").map(
        (g) =>
          `        if (!(${renderJavaExpr(g.expr, { thisName: "aggregate", accessorProps: true })})) return false;`,
      );
    const usesUser = !!ctx.authed && operationGatesUseCurrentUser(op);
    return [
      `    public boolean can${DOMAIN_NAMES.java.type(op.name)}(${idClass} id) {`,
      usesUser ? `        var currentUser = currentUserAccessor.user();` : null,
      ...gateLines("row-free"),
      `        var aggregate = repository.getById(id);`,
      ...gateLines("row-reading"),
      undecidable
        ? `        return false;`
        : `        return ${renderJavaExpr(op.when!, { thisName: "aggregate", accessorProps: true })};`,
      `    }`,
      ``,
    ].filter((l): l is string => l !== null);
  });

  return lines(
    `package ${ctx.pkg};`,
    ``,
    ...[...imports].sort().map((i) => `import ${i};`),
    ``,
    `import org.springframework.stereotype.Service;`,
    `import org.springframework.transaction.annotation.Transactional;`,
    `import org.springframework.context.ApplicationEventPublisher;`,
    ``,
    ctx.entityPkg !== ctx.pkg ? `import ${ctx.entityPkg}.${agg.name};` : null,
    ...(ctx.entityPkg !== ctx.pkg
      ? [...unionReturnNames].sort().map((u) => `import ${ctx.entityPkg}.${u};`)
      : []),
    ctx.domainRepoPkg !== ctx.pkg ? `import ${ctx.domainRepoPkg}.${agg.name}Repository;` : null,
    ...existsReads
      .filter((n) => n !== agg.name)
      .map((n) => {
        const pkg = ctx.repoPkgOf?.(n) ?? ctx.domainRepoPkg;
        return pkg !== ctx.pkg ? `import ${pkg}.${n}Repository;` : null;
      }),
    needsUserAccessor || historyMasks || publishesInRowTenant(agg)
      ? `import ${authPkg(ctx.basePkg)}.CurrentUserAccessor;`
      : null,
    needsUserAccessor || historyMasks || publishesInRowTenant(agg)
      ? `import ${authPkg(ctx.basePkg)}.User;`
      : null,
    publishesInRowTenant(agg) ? `import ${authPkg(ctx.basePkg)}.EventOrigin;` : null,
    anyAudited ? `import ${configPkg(ctx.basePkg)}.RequestContext;` : null,
    // Entity history — the shared wire records + read-time helpers
    // (`api-common`, so one copy serves every audited aggregate).
    historyFind ? `import ${javaAuditApiPkg(ctx.basePkg)}.AuditEntry;` : null,
    historyFind ? `import ${javaAuditApiPkg(ctx.basePkg)}.AuditFieldChange;` : null,
    historyFind ? `import ${javaAuditApiPkg(ctx.basePkg)}.AuditHistory;` : null,
    anyAudited ? `import ${platformPersistencePkg(ctx.basePkg)}.AuditRecord;` : null,
    anyAudited ? `import ${platformPersistencePkg(ctx.basePkg)}.AuditRecordRepository;` : null,
    declaredFinds(repo).some(isPagedFind) || isPagedAutoAll(repo)
      ? `import ${kernelPkg(ctx.basePkg)}.Paged;`
      : null,
    projectTypesImport(ctx.basePkg),
    projectTypesImport(ctx.basePkg),
    projectTypesImport(ctx.basePkg),
    // Domain services the module's GATE expressions call.  A `requires` gate is
    // HOISTED out of the operation body to the caller
    // (`src/ir/util/op-gates.ts`), so it renders `Rules.fee(...)` INTO this
    // service while the entity's `callsDomainService` sweep — the only collector
    // there was — reads the bodies the gates left, in a different file.  Ledger
    // row `F2-CB-C7`, javac "cannot find symbol".  The gate set comes from
    // `callerGates` rather than a local re-enumeration, so a sixth gate site
    // cannot reintroduce the hole; the `when` state gates (rendered by the
    // `can<Op>` companions above) and the find read-gates join it.
    exprsCallDomainService([
      ...callerGates(agg).map((g) => g.expr),
      ...agg.operations.map((o) => o.when),
      ...declaredFinds(repo).flatMap((f) => ladderPredicates(findLadder(f))),
    ])
      ? projectTypesImport(ctx.basePkg)
      : null,
    `import ${configPkg(ctx.basePkg)}.StructuredLog;`,
    ``,
    `@Service`,
    `@Transactional`,
    `public class ${agg.name}Service {`,
    `    private final ${agg.name}Repository repository;`,
    needsUserAccessor ? `    private final CurrentUserAccessor currentUserAccessor;` : null,
    dispatches ? `    private final ApplicationEventPublisher eventPublisher;` : null,
    anyAudited ? `    private final AuditRecordRepository auditRecords;` : null,
    // The repositories an in-app `exists` gate reads through.
    ...existsReads.map((n) => `    private final ${n}Repository ${javaExistsReadField(n)};`),
    ``,
    `    public ${agg.name}Service(${[
      `${agg.name}Repository repository`,
      ...(needsUserAccessor ? ["CurrentUserAccessor currentUserAccessor"] : []),
      ...(dispatches ? ["ApplicationEventPublisher eventPublisher"] : []),
      ...(anyAudited ? ["AuditRecordRepository auditRecords"] : []),
      ...existsReads.map((n) => `${n}Repository ${javaExistsReadField(n)}`),
    ].join(", ")}) {`,
    `        this.repository = repository;`,
    needsUserAccessor ? `        this.currentUserAccessor = currentUserAccessor;` : null,
    dispatches ? `        this.eventPublisher = eventPublisher;` : null,
    anyAudited ? `        this.auditRecords = auditRecords;` : null,
    ...existsReads.map(
      (n) => `        this.${javaExistsReadField(n)} = ${javaExistsReadField(n)};`,
    ),
    `    }`,
    ``,
    ...createLines,
    ...readLines,
    ...historyLines,
    ...historyMapperLines,
    ...findLines,
    ...opLines,
    ...canLines,
    ...destroyLines,
    ...voMappers,
    ...auditActorLines,
    ...(publishesInRowTenant(agg)
      ? [
          // The events' origin is their row's (or stream's) tenant: the outbox
          // capture and the channel envelope (`tenantid`) read the ambient
          // principal, so when the raising principal's tenant is not the row's
          // (a write share) the publish runs in the row tenant's event-origin
          // frame.  Same tenant: the request's own.
          `    private void publishEvents(${javaProjectRef(agg.name)} aggregate) {`,
          `        var __origin = User.currentEventOrigin();`,
          `        var __tenant = java.util.Objects.toString(aggregate.tenantId(), null);`,
          `        if (java.util.Objects.equals(__origin == null ? null : __origin.tenant(), __tenant)) {`,
          `            publishAll(aggregate);`,
          `        } else {`,
          `            CurrentUserAccessor.runAsEventOrigin(`,
          `                new EventOrigin(__tenant, __origin == null ? null : __origin.causedBy()),`,
          `                () -> publishAll(aggregate));`,
          `        }`,
          `    }`,
          ``,
          `    private void publishAll(${javaProjectRef(agg.name)} aggregate) {`,
        ]
      : [`    private void publishEvents(${javaProjectRef(agg.name)} aggregate) {`]),
    `        for (var event : aggregate.pullEvents()) {`,
    // The domain-event narrative line fires at the dispatch seam regardless of
    // whether the event has in-process subscribers — when it does, the in-VM
    // publish follows.
    `            StructuredLog.event(${javaLogEvent("eventDispatched")}, "event_type", event.getClass().getSimpleName(), "aggregate", "${agg.name}");`,
    dispatches ? `            eventPublisher.publishEvent(event);` : null,
    `        }`,
    `    }`,
    `}`,
    ``,
  );
}

/** Every value object reachable from `t`, INCLUDING the ones reached only
 *  through another value object's own fields (`Addr.geo: Geo`).
 *
 *  Each name collected gets a `to<Vo>(<Vo>Request)` mapper emitted below, and
 *  a mapper's body calls the mapper of any VO-typed subfield — so a collector
 *  that stopped at the top level emitted `toAddr` calling an undefined
 *  `toGeo(...)`, and the generated project failed `javac` with "cannot find
 *  symbol: method toGeo(GeoRequest)".  `into` doubles as the visited set, so a
 *  VO reachable by two paths is walked once. */
function collectVoNames(
  t: TypeIR,
  into: Set<string>,
  voLookup: ReadonlyMap<string, readonly FieldIR[]>,
): void {
  if (t.kind === "valueobject") {
    if (into.has(t.name)) return;
    into.add(t.name);
    for (const f of voLookup.get(t.name) ?? []) collectVoNames(f.type, into, voLookup);
  } else if (t.kind === "array") collectVoNames(t.element, into, voLookup);
  else if (t.kind === "optional") collectVoNames(t.inner, into, voLookup);
}

/** True when `agg`'s events carry its row's tenant — a tenant-scoped stream,
 *  or a state `tenantOwned` row a principal of another tenant may write. */
export function publishesInRowTenant(
  agg: Parameters<typeof isTenantScopedStream>[0] & Parameters<typeof eventsCarryRowTenant>[0],
): boolean {
  return isTenantScopedStream(agg) || eventsCarryRowTenant(agg);
}
