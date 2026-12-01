import {
  destroyVersionCheck,
  operationVersionCheck,
  readsIfMatch,
} from "../../../ir/enrich/version-check.js";
import { createInputFields } from "../../../ir/enrich/wire-projection.js";
import type { CachedByIdRead } from "../../../ir/plan/cache.js";
import { findLadder, ladderPredicates } from "../../../ir/plan/gate-ladder.js";
import {
  QUERY_PARAM_MISMATCH_MESSAGES,
  type QueryParamMismatchKind,
} from "../../../ir/plan/index.js";
import { STEP_PROBLEM_MEMBER } from "../../../ir/plan/workflow-steps.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  OperationIR,
  RepositoryIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import type { ApiOperationIR } from "../../../ir/util/api-surface.js";
import {
  apiStatusContext,
  deriveAggregateOperations,
  isAllFind,
  relativeOpPath,
} from "../../../ir/util/api-surface.js";
import { commandBodyOptional } from "../../../ir/util/command-body.js";
import { CONSTANT_FORBIDDEN_DETAIL } from "../../../ir/util/denial-detail.js";
import { valueObjectPool } from "../../../ir/util/reachable-types.js";
import { listReadFind } from "../../../ir/util/read-gates.js";
import {
  fieldCode,
  fieldFixedMessage,
  INTEGER_RANGE_PARAMS,
  type WireRejectionClass,
  wireCode,
  wireFixedDetail,
  wireParams,
  wireSentence,
  wireSentenceFor,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import { lines } from "../../../util/code-builder.js";
import { plural, upperFirst } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { javaProjectRef, javaRef } from "../../_imports/java.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import { requestComponentNamerFor } from "../../_openapi/request-component-names.js";
import { opUnionResponses } from "../../_payload/union-wire.js";
import {
  PG_FOREIGN_KEY_VIOLATION,
  PG_RESTRICT_VIOLATION,
  PG_UNIQUE_VIOLATION,
} from "../../_persistence/pg-sqlstate.js";
import type { SavePreconditionProblem } from "../../_persistence/save-precondition-sql.js";
import { SCHEMA_NAMES } from "../../_symbols/plan.js";
import { jid } from "../java-ident.js";
import { renderJavaExpr } from "../render-expr.js";
import { javaRequestComponentOwners } from "../request-component-owners.js";
import {
  javaErrorVariantExt,
  javaErrorVariantLines,
  javaLit,
  javaMissingFieldMessage,
  javaSentence,
} from "../wire-policy-java.js";
import { javaAuditApiPkg, javaHistoryFind, renderJavaHistoryRoute } from "./audit-history.js";
import {
  cacheScopeReadsPrincipal,
  renderJavaCacheHit,
  renderJavaCacheStore,
} from "./by-id-cache.js";
import { JAVA_PAGED_QUERY_PARAMS } from "./common.js";
import { EMPTY_COMMAND_BODY_PARAM } from "./empty-body-filter.js";
import {
  type JavaRouteDoc,
  javaContractPkg,
  javaRouteDocAnnotations,
  unionErrorExtensions,
  unionSuccessClass,
} from "./openapi-docs.js";
import { declaredFinds, isPagedAutoAll } from "./repository.js";
import { returnUnionSpec, unionWireCtorArgs } from "./unions.js";
import { javaCommandValidatorNames } from "./validator.js";
import { javaIdValueType, wireJavaType } from "./wire.js";
import { STEP_REQUEST_ATTRIBUTE } from "./workflow-steps.js";

const PROBLEM_DETAIL = javaRef("org.springframework.http", "ProblemDetail");
const MEDIA_TYPE = javaRef("org.springframework.http", "MediaType");
const VALID = javaRef("jakarta.validation", "Valid");
const DATA_INTEGRITY = javaRef("org.springframework.dao", "DataIntegrityViolationException");

// ---------------------------------------------------------------------------
// REST controllers + the shared exception advice.  Route shape mirrors
// the other backends (the OpenAPI-parity contract):
//
//   POST   /<plural_snake>              → 201 `{ id }` + Location
//   GET    /<plural_snake>/{id}         → 200 <Agg>Response | 404 (bare)
//   GET    /<plural_snake>              → 200 [<Agg>Response]
//   GET    /<plural_snake>/<find_snake> → 200 [<Agg>Response] (query params)
//   POST   /<plural_snake>/{id}/<op_snake> → 204
//   DELETE /<plural_snake>/{id}         → 204 (lifecycle destroy)
//
// Errors flow through ApiExceptionAdvice → RFC 7807 problem+json:
// DomainException 422 (RS-15), ForbiddenException 403, AggregateNotFound 404,
// MethodArgumentNotValidException 422 (+ `errors[]` extension), fallback 500.
// ---------------------------------------------------------------------------

export interface ControllerCtx {
  basePkg: string;
  pkg: string;
  /** Package of the DTOs + service (imported wildcard when different). */
  applicationPkg: string;
  /** Package the domain unions live in (entity package). */
  entityPkg?: string;
  /** The enclosing context — resolves exception-less return unions. */
  boundedContext?: EnrichedBoundedContextIR;
  /** Strongly-typed id class (default `<Agg>Id`); a TPH concrete passes
   *  its base's `<Base>Id` (the shared single-table key). */
  idClass?: string;
  /** Prepended to @RequestMapping (fullstack mode passes "/api" so the
   *  SPA owns the un-prefixed route space).  Empty for standalone. */
  routePrefix?: string;
  /** Package of the response records (the union schema types live there). */
  responseDtoPkg?: string;
  /** Deployable-wide published request-component namer (the empty request a
   *  param-less operation publishes takes its name from it). */
  requestComponentName?: (owner: {
    kind: "operation";
    aggregate: string;
    operation: string;
  }) => string;
  /** The aggregate's cached by-id read (`src/ir/plan/cache.ts`), when a
   *  `kind: cache` resource on this deployable caches it. */
  cache?: CachedByIdRead;
}

/** Names a declared-find ROUTE method spells itself: the injected `service`
 *  (and the `currentUserAccessor` a gated find reads), the `r` / `response` /
 *  `result` / `problem` locals, and the gate's `currentUser`.  A find param
 *  landing here binds under a `_`-suffixed Java name (`javaLocals`).  The paged
 *  `page`/`pageSize`/`sort`/`dir` query params are deliberately NOT here: a
 *  find param of that name collides on the WIRE (two values for one query
 *  key), which a Java-local rename would only hide. */
const _FIND_ROUTE_METHOD_NAMES: ReadonlySet<string> = new Set([
  "service",
  "currentUserAccessor",
  "currentUser",
  "r",
  "response",
  "result",
  "problem",
]);

export function renderJavaController(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: ControllerCtx,
): string {
  const route = routeSegmentFor(agg.name);
  const idClass = ctx.idClass ?? javaProjectRef(`${agg.name}Id`);
  // THE UNIFICATION SEAM (api-surface.ts): which routes exist and at which
  // path, and which statuses each route publishes, comes from the shared
  // derivation (`doc` below annotates each mapping from its entry).  This file keeps what is
  // genuinely java's: DTO/record names, service calls, handler bodies, the
  // union ProblemDetail arms, and the entity-history route (notLifted).
  const derivedOps = ctx.boundedContext
    ? deriveAggregateOperations(agg, repo, apiStatusContext(ctx.boundedContext))
    : deriveAggregateOperations(agg, repo);
  const opEntries = derivedOps.filter((o) => o.kind === "operation");
  const probeByOp = new Map<unknown, ApiOperationIR>(
    derivedOps.filter((o) => o.kind === "gateProbe").map((o) => [o.operation, o]),
  );
  // A slot an explicit `route` claims is served by that route's controller alone
  // (D-EXPLICIT-ROUTE-WINS), so no mapping is rendered for it here.  The service
  // methods and request records stay — the explicit handler may call them.
  const routed = (o: ApiOperationIR | undefined): ApiOperationIR | undefined =>
    o?.claimedByExplicitRoute ? undefined : o;
  // Optimistic concurrency: an operation route reads the client's expected
  // version from the `If-Match` header (think-time CAS) exactly where the
  // `checksVersion` fact says `if-match`, and forwards it to the service.
  // Other routes thread nothing → byte-identical routes.
  const readsIfMatchFor = (op: OperationIR): boolean =>
    readsIfMatch(operationVersionCheck(agg, op));
  const destroyReadsIfMatch = readsIfMatch(destroyVersionCheck(agg));
  const versioned = agg.operations.some(readsIfMatchFor) || destroyReadsIfMatch;
  //
  // The header binds as a STRING and is parsed by the shared `IfMatch` helper,
  // not as a `@RequestHeader … Integer`.  An entity-tag is a QUOTED string
  // (RFC 9110 §8.8.3), so a client echoing back the ETag it was given sends
  // `If-Match: "3"` — and Spring's default String→Integer converter throws on
  // that, answering **400 for a spec-correct request**.  The other four
  // backends all strip the quotes before converting (hono `parseIfMatch`,
  // .NET `Trim('"')`, python `.strip(chr(34))`, elixir `String.trim("\"")`),
  // so java binding the raw value to a number was the one backend that could
  // not accept what the others do — invisible because no generated client has
  // ever sent the header.
  //
  // The header stays OUT of the published OpenAPI document (`hidden`), as on
  // the other four backends, which all read it at the HTTP edge without
  // declaring it.  Published, it is a free-form string the contract fuzzer
  // fills with values that are not an entity-tag, and the 400
  // `problem.malformed-if-match` they earn is in no route's declared error set
  // (a DELETE declares none for its body, having none).
  const ifMatchHeader = `, @io.swagger.v3.oas.annotations.Parameter(hidden = true) @RequestHeader(value = "If-Match", required = false) String ifMatch`;
  const ifMatchHeaderParam = (op: OperationIR): string =>
    readsIfMatchFor(op) ? ifMatchHeader : "";
  const ifMatchServiceArg = (op: OperationIR): string =>
    readsIfMatchFor(op) ? ", IfMatch.expectedVersion(ifMatch)" : "";
  // The id's raw value type — `UUID` as an import marker (M-T9.86), so the
  // path-variable / find-param spellings below derive their own import.
  const idJava = javaIdValueType();
  // OpenAPI metadata (openapi-docs.ts): each mapping's published statuses come
  // from the same derived entry the method renders.
  const doc = (
    entry: ApiOperationIR,
    success: JavaRouteDoc["success"],
    extra: Partial<JavaRouteDoc> = {},
  ): string[] =>
    javaRouteDocAnnotations(ctx.basePkg, { success, errors: entry.errorStatuses, ...extra });
  const reqName =
    ctx.requestComponentName ??
    ((o: { aggregate: string; operation: string }) =>
      requestComponentNamerFor(
        ctx.boundedContext ? javaRequestComponentOwners([ctx.boundedContext]) : [],
      )({ kind: "operation", aggregate: o.aggregate, operation: o.operation }));
  /** The named empty request a param-less operation publishes. */
  const emptyRequestOf = (op: OperationIR): Partial<JavaRouteDoc> =>
    op.params.length === 0
      ? {
          requestBodyClass: `${javaContractPkg(ctx.basePkg)}.${reqName({ kind: "operation", aggregate: agg.name, operation: op.name })}`,
        }
      : {};

  // Authorization gates on finds (default-deny) — a `requires <expr>` runs in
  // the controller action before delegating to the service, throwing
  // ForbiddenException (→ 403 via ApiExceptionAdvice).  When the gate reads the
  // principal the controller injects a
  // `CurrentUserAccessor`; `requires true` needs neither.
  // Entity history (docs/audit.md §3) — the derived `GET /{id}/history`.  Read
  // off the enrichment-derived `historyFind` (which sits BESIDE `finds`), so
  // the route's gate is the one enrichment copied from the aggregate's list
  // read and cannot drift from it.  Its gate joins the find gates for the
  // import / accessor-injection decisions below.
  const historyFind = javaHistoryFind(repo);
  // The LIST read (`find all`).  `declaredFinds` filters it out — the list
  // endpoint has its own route shape (paging controls / the `<Agg>Paged`
  // envelope), emitted below rather than in the named-find loop — so its gate
  // has to be picked up explicitly or it is silently dropped and the list
  // serves ungated (`listReadGate`'s header for why this is a shared helper).
  const listRead = listReadFind(repo);
  const listReadGated = listRead?.requires ? listRead : undefined;
  const gatedFinds = [
    ...declaredFinds(repo).filter((f) => !f.synthesized && f.requires),
    ...(listReadGated ? [listReadGated] : []),
    ...(historyFind && ladderPredicates(findLadder(historyFind))[0] ? [historyFind] : []),
  ];
  const anyFindGate = gatedFinds.length > 0;
  const anyFindGateUsesUser = gatedFinds.some((f) => exprUsesCurrentUser(f.requires));
  /** Gate lines for one find action: bind the principal (when the predicate
   *  reads it) then a 403 on failure. */
  const findGateLines = (
    f: (typeof gatedFinds)[number],
    locals?: ReadonlyMap<string, string>,
  ): string[] => {
    const gl: string[] = [];
    if (exprUsesCurrentUser(f.requires)) {
      gl.push(`        var currentUser = currentUserAccessor.user();`);
    }
    const ctx = locals
      ? { thisName: "this", paramExpr: (n: string) => locals.get(n) }
      : { thisName: "this" };
    gl.push(
      `        if (!(${renderJavaExpr(f.requires!, ctx)})) throw new ForbiddenException(${JSON.stringify(
        `Forbidden: find ${f.name}`,
      )});`,
    );
    return gl;
  };

  const unionImports = new Set<string>();
  // Extern ops route identically — the service dispatches to the
  // user-supplied handler instead of an aggregate method.
  // The side-effect-free `can_<op>` companion of a `when`-gated operation
  // (criterion.md, use site 2): GET → loads the aggregate, evaluates the
  // predicate, returns `{ allowed }` so a UI can enable/disable the action
  // without invoking it.  The service owns the load + predicate; the
  // controller wraps the boolean in the shared `CanResponse` record.
  const readGateFind = routed(derivedOps.find((o) => o.kind === "getById"))?.find;
  const canRouteLines = (op: (typeof agg.operations)[number]): string[] => {
    const probe = routed(probeByOp.get(op));
    if (!probe) return [];
    return [
      `    @GetMapping("${relativeOpPath(probe)}")`,
      ...doc(probe, { status: 200 }),
      `    public CanResponse can${upperFirst(op.name)}${agg.name}(@PathVariable ${idJava} id) {`,
      // The by-id read's own gate refuses first (403), exactly as `GET /{id}`
      // does; the service then runs the operation's gate ladder (ir/plan/gate-ladder.ts).
      ...(readGateFind && ladderPredicates(findLadder(readGateFind))[0]
        ? findGateLines(readGateFind)
        : []),
      `        return new CanResponse(service.can${upperFirst(op.name)}(new ${idClass}(id)));`,
      `    }`,
      ``,
    ];
  };
  const opRoutes = opEntries.flatMap((entry) => {
    const op = entry.operation!;
    if (entry.claimedByExplicitRoute) return canRouteLines(op);
    // NAMED FIX (unification): the mount honors `routeSlug` — java was the
    // only backend rendering `snake(op.name)` here, so a `urlStyle: resource`
    // op mounted at a URL the other four backends (and every generated
    // client) do not use.
    const opMapping = `    @PostMapping("${relativeOpPath(entry)}")`;
    {
      const hasParams = op.params.length > 0;
      const reqType = `${upperFirst(op.name)}${agg.name}Request`;
      const spec = ctx.boundedContext ? returnUnionSpec(op, ctx.boundedContext) : undefined;
      if (spec) {
        // Exception-less return: switch the tagged domain union — error
        // variants → RFC-7807 ProblemDetail at their mapped status,
        // success variants → 200 with the polymorphic wire record.
        if (ctx.entityPkg && ctx.entityPkg !== ctx.pkg) {
          unionImports.add(`${ctx.entityPkg}.${spec.name}`);
          for (const m of spec.members) unionImports.add(`${ctx.entityPkg}.${spec.name}_${m.tag}`);
        }
        const arms = spec.arms.flatMap((a) => {
          if (a.isError) {
            // The error variant's DECLARED FIELDS ride the problem body as 7807
            // extension members — `error NotFound { resource: string }` puts
            // `"resource": "<value>"` alongside type/title/status/detail, which
            // is what the other four backends send and what the emitted OpenAPI
            // for this union already declares.  Omitting them shipped a body
            // whose declared payload was silently empty (RS-19): the arm
            // carried the right STATUS and no DATA, so a client reading
            // `body.resource` got null on java alone.
            const props = a.member.shape === "record" ? a.member.fields : [];
            return [
              `            case ${spec.name}_${a.tag} v -> {`,
              ...javaErrorVariantLines({
                tag: a.tag,
                overrides: ctx.boundedContext?.errorStatusOverrides,
                problemType: PROBLEM_DETAIL,
                mediaType: MEDIA_TYPE,
                indent: "                ",
                props: [
                  ...props.map(
                    (f) =>
                      `problem.setProperty(${JSON.stringify(f.name)}, v.${jid(f.name)}()${f.isId ? ".value()" : ""});`,
                  ),
                  ...(ctx.boundedContext
                    ? javaErrorVariantExt(ctx.boundedContext, a.tag, "", (name) => {
                        const f = props.find((pf) => pf.name === name);
                        return `v.${jid(name)}()${f?.isId ? ".value()" : ""}`;
                      })
                    : []),
                ],
                emit: "yield",
              }),
              `            }`,
            ];
          }
          const ctor = `new ${spec.name}Response_${a.tag}(${unionWireCtorArgs(a.member).join(", ")})`;
          return [
            `            case ${spec.name}_${a.tag} v ->`,
            `                ResponseEntity.ok((${spec.name}Response) ${ctor});`,
          ];
        });
        const split = opUnionResponses(
          (op.returnType as Extract<typeof op.returnType, { kind: "union" }>).variants,
          ctx.boundedContext!,
        );
        const dtoPkg = ctx.responseDtoPkg ?? ctx.applicationPkg;
        return [
          opMapping,
          ...doc(
            entry,
            { status: 200, schemaClass: `${dtoPkg}.${unionSuccessClass(split)}` },
            { errorExtensions: unionErrorExtensions(split, dtoPkg), ...emptyRequestOf(op) },
          ),
          hasParams
            ? `    public ResponseEntity<?> ${op.name}${agg.name}(@PathVariable ${idJava} id, @${VALID} @RequestBody ${reqType} request${ifMatchHeaderParam(op)}) {`
            : `    public ResponseEntity<?> ${op.name}${agg.name}(@PathVariable ${idJava} id, ${EMPTY_COMMAND_BODY_PARAM}${ifMatchHeaderParam(op)}) {`,
          `        CatalogLog.event(${javaLogEvent("operationInvoked")}, "aggregate", "${agg.name}", "op", "${op.name}", "id", id);`,
          `        httpMetrics.recordDomainOperation("${agg.name}", "${op.name}");`,
          hasParams
            ? `        var result = service.${jid(op.name)}(new ${idClass}(id), request${ifMatchServiceArg(op)});`
            : `        var result = service.${jid(op.name)}(new ${idClass}(id)${ifMatchServiceArg(op)});`,
          `        return switch (result) {`,
          ...arms,
          `        };`,
          `    }`,
          ``,
          ...canRouteLines(op),
        ];
      }
      if (op.returnType) {
        // Scalar (non-union) return (BUG-003): 200 with the returned value
        // serialized to wire, instead of computing-then-discarding as 204.
        // The service already returns the wire-typed value (domain→wire happens
        // there, parallel to the union path's captured `result`); the controller
        // just wraps it in `ResponseEntity.ok`.  A CONCRETE `ResponseEntity<WireType>`
        // lets springdoc infer the 200 body natively (unlike the union's
        // `ResponseEntity<?>`, which needs the explicit `successRef`).  The
        // type is BOXED (`Boolean`/`Integer`/`Long`, not the primitive) because
        // it sits in a generic position — `ResponseEntity<boolean>` doesn't
        // compile (`operation taken(): bool`).
        const wireRet = wireJavaType(op.returnType, "Response", true);
        return [
          opMapping,
          ...doc(entry, { status: 200 }, emptyRequestOf(op)),
          hasParams
            ? `    public ResponseEntity<${wireRet}> ${op.name}${agg.name}(@PathVariable ${idJava} id, @${VALID} @RequestBody ${reqType} request${ifMatchHeaderParam(op)}) {`
            : `    public ResponseEntity<${wireRet}> ${op.name}${agg.name}(@PathVariable ${idJava} id, ${EMPTY_COMMAND_BODY_PARAM}${ifMatchHeaderParam(op)}) {`,
          `        CatalogLog.event(${javaLogEvent("operationInvoked")}, "aggregate", "${agg.name}", "op", "${op.name}", "id", id);`,
          `        httpMetrics.recordDomainOperation("${agg.name}", "${op.name}");`,
          hasParams
            ? `        var result = service.${jid(op.name)}(new ${idClass}(id), request${ifMatchServiceArg(op)});`
            : `        var result = service.${jid(op.name)}(new ${idClass}(id)${ifMatchServiceArg(op)});`,
          `        return ResponseEntity.ok(result);`,
          `    }`,
          ``,
          ...canRouteLines(op),
        ];
      }
      return [
        opMapping,
        ...doc(entry, { status: 204 }, emptyRequestOf(op)),
        `    @ResponseStatus(HttpStatus.NO_CONTENT)`,
        hasParams
          ? `    public void ${op.name}${agg.name}(@PathVariable ${idJava} id, @${VALID} @RequestBody ${reqType} request${ifMatchHeaderParam(op)}) {`
          : `    public void ${op.name}${agg.name}(@PathVariable ${idJava} id, ${EMPTY_COMMAND_BODY_PARAM}${ifMatchHeaderParam(op)}) {`,
        `        CatalogLog.event(${javaLogEvent("operationInvoked")}, "aggregate", "${agg.name}", "op", "${op.name}", "id", id);`,
        `        httpMetrics.recordDomainOperation("${agg.name}", "${op.name}");`,
        hasParams
          ? `        service.${jid(op.name)}(new ${idClass}(id), request${ifMatchServiceArg(op)});`
          : `        service.${jid(op.name)}(new ${idClass}(id)${ifMatchServiceArg(op)});`,
        `    }`,
        ``,
        ...canRouteLines(op),
      ];
    }
  });

  // NAMED FIX (unification): the DELETE gate is the shared `emitsRestDestroy`
  // (canonical destroy), not `destroys.length > 0` — a named-only destroy is a
  // domain command, and java was the only backend mounting a generic DELETE
  // for it (a route its own OpenAPI customizer refused to document).
  const destroyEntry = routed(derivedOps.find((o) => o.kind === "destroy"));
  const destroyRoutes = destroyEntry
    ? [
        `    @DeleteMapping("${relativeOpPath(destroyEntry)}")`,
        ...doc(destroyEntry, { status: 204 }),
        `    @ResponseStatus(HttpStatus.NO_CONTENT)`,
        `    public void destroy${agg.name}(@PathVariable ${idJava} id${destroyReadsIfMatch ? ifMatchHeader : ""}) {`,
        `        service.destroy${agg.name}(new ${idClass}(id)${
          destroyReadsIfMatch ? ", IfMatch.expectedVersion(ifMatch)" : ""
        });`,
        `    }`,
        ``,
      ]
    : [];

  const createEntry = routed(derivedOps.find((o) => o.kind === "create"));
  const createRoute = createEntry
    ? [
        `    @PostMapping${relativeOpPath(createEntry) === "" ? "" : `("${relativeOpPath(createEntry)}")`}`,
        ...doc(createEntry, { status: 201 }),
        // RS-39 — a create with no input fields publishes an optional body (the
        // filter hands an empty one over as `{}`, so `request` is never null).
        `    public ResponseEntity<Create${agg.name}Response> create${agg.name}(@${VALID} @RequestBody${commandBodyOptional(createInputFields(agg)) ? "(required = false)" : ""} Create${agg.name}Request request) {`,
        `        var id = service.create${agg.name}(request);`,
        `        CatalogLog.event(${javaLogEvent("aggregateCreated")}, "aggregate", "${agg.name}", "id", id.value());`,
        `        httpMetrics.recordDomainOperation("${agg.name}", "create");`,
        `        return ResponseEntity.created(URI.create("${ctx.routePrefix ?? ""}/${route}/" + id.value()))`,
        `            .body(new Create${agg.name}Response(id.value()));`,
        `    }`,
        ``,
      ]
    : [];
  const pagedAutoAll = isPagedAutoAll(repo);
  const getByIdEntry = routed(derivedOps.find((o) => o.kind === "getById"));
  // The by-id read goes through the cache only when its route is this
  // controller's (an explicit route claims the slot otherwise).
  const cache = getByIdEntry ? ctx.cache : undefined;
  const needsAccessor = anyFindGateUsesUser || (!!cache && cacheScopeReadsPrincipal(cache));
  const allEntry = derivedOps.find((o) => isAllFind(o));
  const allClaimed = allEntry?.claimedByExplicitRoute === true;
  const allDoc = allEntry ? doc(allEntry, { status: 200 }) : [];
  const body = [
    ...createRoute,
    ...(getByIdEntry
      ? [
          `    @GetMapping("${relativeOpPath(getByIdEntry)}")`,
          ...doc(getByIdEntry, { status: 200 }),
          `    public ResponseEntity<${agg.name}Response> get${agg.name}ById(@PathVariable ${idJava} id) {`,
          // The aggregate's read gate (`policy { read T requires <expr> }`) gates
          // this read, BEFORE the load (403 for an existing and a missing id
          // alike).  The same gate sits on the list read `all`, so its imports
          // and the principal accessor are wired above.
          ...(getByIdEntry.find && ladderPredicates(findLadder(getByIdEntry.find))[0]
            ? findGateLines(getByIdEntry.find)
            : []),
          // RS-27 — the service THROWS AggregateNotFoundException on a miss (it
          // never returns null), so the `@RestControllerAdvice` renders the RFC-9457
          // envelope with the `"<Agg> <id> not found"` detail.  Answering
          // `ResponseEntity.notFound().build()` here would send Spring's own bare 404
          // with an EMPTY BODY instead.
          ...(cache
            ? [
                ...renderJavaCacheHit(
                  cache,
                  "id",
                  "objectMapper",
                  "currentUserAccessor",
                  `${agg.name}Response`,
                ),
                ...renderJavaCacheStore(
                  cache,
                  "id",
                  `service.get${agg.name}ById(new ${idClass}(id))`,
                  "objectMapper",
                ),
              ]
            : [
                `        return ResponseEntity.ok(service.get${agg.name}ById(new ${idClass}(id)));`,
              ]),
          `    }`,
          ``,
        ]
      : []),
    // Entity history — two path segments, so no collision with the `/{id}`
    // pattern above.
    ...(historyFind ? renderJavaHistoryRoute(agg, historyFind, idJava, idClass) : []),
    ...opRoutes,
    // Auto-findAll (M-T2.6): paged for a plain relational aggregate — the
    // `<Agg>Paged` envelope + page/pageSize/sort/dir controls, matching every
    // other backend.  A non-paged findAll (document/embedded/inheritance) keeps
    // the bare-array `List<<Agg>Response>`.
    ...(allClaimed
      ? []
      : pagedAutoAll
        ? [
            `    @GetMapping`,
            ...allDoc,
            `    public ${SCHEMA_NAMES.paged(agg.name)} all${agg.name}(${JAVA_PAGED_QUERY_PARAMS.join(", ")}) {`,
            ...(listReadGated ? findGateLines(listReadGated) : []),
            `        var result = service.all${agg.name}(page, pageSize, sort, dir);`,
            `        return new ${SCHEMA_NAMES.paged(agg.name)}(result.items(), result.page(), result.pageSize(), result.total(), result.totalPages());`,
            `    }`,
            ``,
          ]
        : [
            `    @GetMapping`,
            ...allDoc,
            `    public List<${agg.name}Response> all${agg.name}() {`,
            ...(listReadGated ? findGateLines(listReadGated) : []),
            `        return service.all${agg.name}();`,
            `    }`,
            ``,
          ]),
    ...destroyRoutes,
  ];
  while (body[body.length - 1] === "") body.pop();

  return lines(
    `package ${ctx.pkg};`,
    ``,
    `import java.net.URI;`,
    `import java.util.List;`,
    ``,
    `import org.springframework.http.HttpStatus;`,
    `import org.springframework.http.ResponseEntity;`,
    `import org.springframework.web.bind.annotation.*;`,
    ``,
    ctx.applicationPkg !== ctx.pkg ? `import ${ctx.applicationPkg}.*;` : null,
    ...[...unionImports].sort().map((i) => `import ${i};`),
    // No `Paged;` import: since F2-W-07 the controller never names the generic
    // — both paged arms (declared find + auto-findAll) return `<Agg>Paged` and
    // bind the service's `Paged<T>` through `var`.
    // Optimistic concurrency: the shared `If-Match` entity-tag parser.  Guarded
    // on the package so a byLayer layout (controller already in `<base>.api`)
    // does not import from its own package.
    versioned && ctx.pkg !== `${ctx.basePkg}.api` ? `import ${ctx.basePkg}.api.IfMatch;` : null,
    anyFindGate ? `import ${ctx.basePkg}.domain.common.ForbiddenException;` : null,
    needsAccessor ? `import ${ctx.basePkg}.auth.CurrentUserAccessor;` : null,
    cache ? `import ${ctx.basePkg}.config.ByIdCaches;` : null,
    // Entity history — the shared `AuditEntry` wire record.  Under byLayer the
    // controller already lives in `<base>.api`, so the import is emitted only
    // when the layout routes it elsewhere (byFeature).
    historyFind && ctx.pkg !== javaAuditApiPkg(ctx.basePkg)
      ? `import ${javaAuditApiPkg(ctx.basePkg)}.AuditEntry;`
      : null,
    `import ${ctx.basePkg}.domain.ids.*;`,
    `import ${ctx.basePkg}.domain.enums.*;`,
    `import ${ctx.basePkg}.config.CatalogLog;`,
    `import ${ctx.basePkg}.config.HttpMetrics;`,
    ``,
    `@RestController`,
    `@RequestMapping("${ctx.routePrefix ?? ""}/${route}")`,
    `public class ${plural(agg.name)}Controller {`,
    `    private final ${agg.name}Service service;`,
    `    private final HttpMetrics httpMetrics;`,
    needsAccessor ? `    private final CurrentUserAccessor currentUserAccessor;` : null,
    cache ? `    private final tools.jackson.databind.ObjectMapper objectMapper;` : null,
    ``,
    `    public ${plural(agg.name)}Controller(${agg.name}Service service, HttpMetrics httpMetrics${needsAccessor ? ", CurrentUserAccessor currentUserAccessor" : ""}${cache ? ", tools.jackson.databind.ObjectMapper objectMapper" : ""}) {`,
    `        this.service = service;`,
    `        this.httpMetrics = httpMetrics;`,
    needsAccessor ? `        this.currentUserAccessor = currentUserAccessor;` : null,
    cache ? `        this.objectMapper = objectMapper;` : null,
    `    }`,
    ``,
    ...initBinderLines(agg, ctx.boundedContext ? valueObjectPool(ctx.boundedContext) : []),
    ...body,
    `}`,
    ``,
  );
}

/** Register this aggregate's command validators on the controller's
 *  WebDataBinder so `@Valid @RequestBody` runs them.  The per-request binder
 *  targets ONE request DTO, and `addValidators` asserts every added validator
 *  supports that target — so we add only the one matching `binder.getTarget()`.
 *  The Spring seam analogous to .NET registering the FluentValidation pipeline
 *  behavior.  Emitted only when a validator exists. */
function initBinderLines(
  agg: EnrichedAggregateIR,
  vos: readonly import("../../../ir/types/loom-ir.js").ValueObjectIR[],
): (string | null)[] {
  const validators = javaCommandValidatorNames(agg, vos);
  if (validators.length === 0) return [];
  return [
    `    @InitBinder`,
    `    void initBinder(${javaRef("org.springframework.web.bind", "WebDataBinder")} binder) {`,
    `        var target = binder.getTarget();`,
    ...validators.map(
      (v) =>
        `        if (target instanceof ${v.requestType}) binder.addValidators(new ${v.className}());`,
    ),
    `    }`,
    ``,
  ];
}

/** RFC 7807 problem+json advice — the DomainExceptionFilter / Hono
 *  onError analog: same statuses, same envelope, same 422 `errors[]`
 *  extension shape, so the frontend ACL works against any backend. */
/** `api/IfMatch.java` — the optimistic-concurrency precondition parser.
 *
 *  Emitted only when some in-scope aggregate is `versioned`.
 *
 *  The header cannot bind straight to an `Integer`: an entity-tag is a QUOTED
 *  string (RFC 9110 §8.8.3), so a client that echoes back the `ETag` it was
 *  given sends `If-Match: "3"` and Spring's default String→Integer converter
 *  throws — a **400 for a spec-correct request**.  Every other Loom backend
 *  strips the quotes first, so this brings java onto the same grammar:
 *
 *    `3`      — bare integer (what the generated clients and the other four
 *               backends have always accepted)
 *    `"3"`    — strong entity-tag, the spelling `ETag` hands the client
 *    `*`      — RFC "any current representation": no precondition
 *
 *  Anything else (including a weak `W/"3"`, which is not a usable concurrency
 *  validator) yields `null`, which the service treats as "no client
 *  precondition" and falls back to write-time CAS — the same stance the other
 *  backends take on an unparseable value. */
export function renderIfMatchHeaderParser(basePkg: string): string {
  return lines(
    `package ${basePkg}.api;`,
    ``,
    `/** Parses the \`If-Match\` optimistic-concurrency precondition. */`,
    `public final class IfMatch {`,
    `    private IfMatch() {}`,
    ``,
    `    /** The client's expected version, or {@code null} when the header is`,
    `     *  absent, {@code *}, or not a form this API accepts. */`,
    `    public static Integer expectedVersion(String header) {`,
    `        if (header == null) return null;`,
    `        var raw = header.trim();`,
    `        if ("*".equals(raw)) return null;`,
    `        var tag = raw.startsWith("W/") ? raw.substring(2) : raw;`,
    `        if (tag.length() >= 2 && tag.charAt(0) == '"' && tag.charAt(tag.length() - 1) == '"') {`,
    `            tag = tag.substring(1, tag.length() - 1);`,
    `        }`,
    `        try {`,
    `            return Integer.valueOf(tag);`,
    `        } catch (NumberFormatException e) {`,
    `            throw new Malformed(header);`,
    `        }`,
    `    }`,
    ``,
    `    /** The header is not a form this API accepts. */`,
    `    public static final class Malformed extends RuntimeException {`,
    `        private static final long serialVersionUID = 1L;`,
    `        public Malformed(String header) {`,
    `            super(${javaLit(wireSentence("malformed-if-match").prefix)} + header);`,
    `        }`,
    `    }`,
    `}`,
    ``,
  );
}

/** `api/NoNulChar.java` — the NUL guard every request STRING carries.
 *
 *  A declared `string` lands in a Postgres `text` column, which cannot hold
 *  U+0000: the driver rejects the row and the error escapes as a **500**
 *  (schemathesis F20). NUL is a legal JSON string character, so nothing
 *  upstream refuses it.
 *
 *  A CUSTOM Bean Validation constraint rather than `@Pattern`, for two reasons.
 *  It rides the `@Valid @RequestBody` walk the request records already carry,
 *  so the failure lands in `ApiExceptionAdvice.onValidation` and answers the
 *  same 422 + pointer every other bad field gets — no new arm. And springdoc
 *  does not know it, so the constraint is ENFORCED WITHOUT BEING PUBLISHED:
 *  `@Pattern` would put a `pattern` on every string in every schema, a large
 *  noisy contract change for a character no real client sends, and a server
 *  stricter than its contract is safe where the reverse (F21) is not.
 *
 *  Null passes: absence is `@NotNull`'s question, not this one, so an OPTIONAL
 *  component is not made required by carrying the guard. */
export function renderNoNulCharConstraint(basePkg: string): string {
  return lines(
    `package ${basePkg}.api;`,
    ``,
    `import java.lang.annotation.Documented;`,
    `import java.lang.annotation.ElementType;`,
    `import java.lang.annotation.Retention;`,
    `import java.lang.annotation.RetentionPolicy;`,
    `import java.lang.annotation.Target;`,
    ``,
    `import jakarta.validation.Constraint;`,
    `import jakarta.validation.ConstraintValidator;`,
    `import jakarta.validation.ConstraintValidatorContext;`,
    `import jakarta.validation.Payload;`,
    ``,
    `/** Refuses a U+0000 the Postgres {@code text} type cannot store. */`,
    `@Documented`,
    `@Constraint(validatedBy = NoNulChar.Validator.class)`,
    // RECORD_COMPONENT is the one that matters (the DTOs are records); FIELD
    // and PARAMETER are where javac propagates a record component's
    // annotations, and the walk reads them there.
    // TYPE_USE is what lets the guard ride a container ELEMENT
    // (`List<@NoNulChar String>`): the validator takes a `String`, so a
    // `List<String>` component carrying the annotation directly is an
    // `UnexpectedTypeException` at request time — a 500, not a 422.
    `@Target({`,
    `    ElementType.RECORD_COMPONENT,`,
    `    ElementType.FIELD,`,
    `    ElementType.PARAMETER,`,
    `    ElementType.TYPE_USE`,
    `})`,
    `@Retention(RetentionPolicy.RUNTIME)`,
    `public @interface NoNulChar {`,
    `    String message() default "must not contain a NUL character";`,
    ``,
    `    Class<?>[] groups() default {};`,
    ``,
    `    Class<? extends Payload>[] payload() default {};`,
    ``,
    `    class Validator implements ConstraintValidator<NoNulChar, String> {`,
    `        @Override`,
    `        public boolean isValid(String value, ConstraintValidatorContext context) {`,
    `            return value == null || value.indexOf('\\0') < 0;`,
    `        }`,
    `    }`,
    `}`,
    ``,
  );
}

/** The servlet filter that turns a wrong verb on a STATIC sub-path into the
 *  honest 405 + `Allow`, instead of the `{id}` route's `422`.
 *
 *  Spring's `RequestMappingHandlerMapping` ranks a DIRECT path match above a
 *  pattern one, but it ranks by PATH before it considers the method: for
 *  `DELETE /api/customers/by_email` the GET-only find is eliminated on method
 *  and `DELETE /api/customers/{id}` is left standing as a full match, so the
 *  `{id}` converter answers 422 for a path with no DELETE at all (schemathesis
 *  F18). The check therefore has to run BEFORE handler mapping, which puts it
 *  in the servlet filter chain rather than a `HandlerInterceptor` (those run
 *  after the handler is already chosen).
 *
 *  It RAISES Spring's own `HttpRequestMethodNotSupportedException` and hands it
 *  to the `handlerExceptionResolver` rather than writing a body itself. A
 *  filter sits outside `DispatcherServlet`, so a thrown exception would never
 *  reach `@RestControllerAdvice`; resolving it explicitly puts it back on the
 *  advice's own path. The payoff is that this emits NO envelope of its own —
 *  the 405 body, and the `Allow` header the F26 fix now forwards off
 *  `ErrorResponse.getHeaders()`, are produced by exactly the code that answers
 *  a framework-detected method miss. There is nothing here that can drift.
 *
 *  (Writing the body directly was tried first and rejected: it needs an
 *  `ObjectMapper`, and a raw one does not carry Spring's
 *  `ProblemDetailJacksonMixin` — the suppression that keeps `type` from being
 *  emitted twice, once by the getter and once by the `setProperty` any-getter.) */
export function renderStaticSubpathMethodFilter(
  basePkg: string,
  statics: Record<string, string[]>,
): string {
  const entries = Object.entries(statics).sort(([a], [b]) => a.localeCompare(b));
  return lines(
    `package ${basePkg}.api;`,
    ``,
    `import java.io.IOException;`,
    `import java.util.List;`,
    `import java.util.Map;`,
    ``,
    `import org.springframework.beans.factory.annotation.Qualifier;`,
    `import org.springframework.stereotype.Component;`,
    `import org.springframework.web.HttpRequestMethodNotSupportedException;`,
    `import org.springframework.web.filter.OncePerRequestFilter;`,
    `import org.springframework.web.servlet.HandlerExceptionResolver;`,
    ``,
    `import jakarta.servlet.FilterChain;`,
    `import jakarta.servlet.ServletException;`,
    `import jakarta.servlet.http.HttpServletRequest;`,
    `import jakarta.servlet.http.HttpServletResponse;`,
    ``,
    `/** A STATIC one-segment sub-path is captured by the sibling {id} route under`,
    ` *  any verb it does not itself serve, and the {id} converter then answers 422`,
    ` *  for a path that has no such method at all.  405 is the honest answer and`,
    ` *  the only one that can carry an Allow the caller can act on (RFC 9110`,
    ` *  15.5.6).  Runs before handler mapping, which is why it is a filter. */`,
    `@Component`,
    `public class StaticSubpathMethodFilter extends OncePerRequestFilter {`,
    `    private static final Map<String, List<String>> ALLOWED = Map.ofEntries(`,
    ...entries.map(
      ([path, methods], i) =>
        `        Map.entry(${JSON.stringify(path)}, List.of(${methods
          .map((m) => JSON.stringify(m))
          .join(", ")}))${i === entries.length - 1 ? "" : ","}`,
    ),
    `    );`,
    ``,
    `    private final HandlerExceptionResolver resolver;`,
    ``,
    `    public StaticSubpathMethodFilter(@Qualifier("handlerExceptionResolver") HandlerExceptionResolver resolver) {`,
    `        this.resolver = resolver;`,
    `    }`,
    ``,
    `    @Override`,
    `    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)`,
    `            throws ServletException, IOException {`,
    `        var allow = ALLOWED.get(request.getRequestURI());`,
    `        if (allow == null || allow.contains(request.getMethod())) {`,
    `            chain.doFilter(request, response);`,
    `            return;`,
    `        }`,
    // The handler argument is null on purpose: no handler was selected (that
    // is the point), and ExceptionHandlerExceptionResolver still finds
    // @RestControllerAdvice handlers for a null handler.
    `        resolver.resolveException(`,
    `            request, response, null, new HttpRequestMethodNotSupportedException(request.getMethod(), allow));`,
    `    }`,
    `}`,
    ``,
  );
}

export function renderApiExceptionAdvice(
  basePkg: string,
  hasUniqueKeys = false,
  hasVersioned = false,
  /** App-wide `httpStatus` overrides for the structural-conflict built-ins
   *  (M-T3.4a). Every hardcoded 409 site below resolves through it, defaulting
   *  to 409 → byte-identical output with no override. */
  structuralErrorStatuses?: Record<string, number>,
  /** True when a hard delete in this project can trip Postgres
   *  `restrict_violation` (a cross-aggregate `X id` FK is `ON DELETE RESTRICT`).
   *  The integrity handler below carries every SQLSTATE arm, so it is emitted
   *  when any of them can fire: gating it on `hasUniqueKeys` alone left a
   *  reference-carrying, unique-free project answering 500 on a
   *  still-referenced delete, where the other four backends — and this project's
   *  own OpenAPI declaration — say `ReferencedInUse`. */
  hasReferencedDelete = false,
  /** True when a write here can name a reference row that does not exist (a
   *  cross-aggregate `X id` on the aggregate or on a contained part).  The
   *  integrity handler then carries the 23503 → domain-floor arm.  See
   *  `aggregatesCanTripDanglingReference`. */
  hasDanglingRef = false,
  /** The `.ddd` member names in this project whose Java identifier had to be
   *  mangled (M-T6.36).  The pointer mapper inverts them so a validation error
   *  on a reserved-word field publishes `/case`, not `/case_` — the same
   *  pointer every other backend answers with.  Empty ⇒ byte-identical to
   *  pre-M-T6.36 output. */
  mangledWireNames: readonly string[] = [],
  /** True when a hosted value object declares an invariant — the advice then
   *  carries the `ValueObjectInvariantException` handler (M-T5.1).  False ⇒
   *  byte-identical. */
  valueObjectInvariants = false,
  /** True when a named aggregate rule can trip at the domain floor — the
   *  `onDomain` handler then answers a `DomainException` carrying a rule code
   *  with the same errors[] entry (M-T1.11 (c)).  False ⇒ byte-identical. */
  domainFloorCodes = false,
  /** The aggregates a still-referenced DELETE can name, as `[route segment,
   *  aggregate name]`.  The advice is app-global, so it reads the aggregate
   *  off the request path and answers the same `<Aggregate> is still
   *  referenced…` sentence every other backend does. */
  referencedSubjects: ReadonlyArray<readonly [string, string]> = [],
  /** True when some route binds the `If-Match` header — the same gate that
   *  emits `api/IfMatch.java`, so the malformed-header arm never names a class
   *  the project lacks (an event-sourced aggregate is versioned yet binds no
   *  `If-Match`). */
  readsIfMatch = false,
  /** The `[route segment, params.type]` pairs of the aggregates served here
   *  (`aggregateRouteTypes`): a refusal answered on one's routes carries its
   *  identity key. */
  routeTypes: ReadonlyArray<readonly [string, string]> = [],
  /** The problem document each save-time precondition error answers — the
   *  advice then carries the `SavePreconditionException` arm. */
  savePreconditionProblems: readonly SavePreconditionProblem[] = [],
  /** True when a workflow body holds a `step` block: a refusal answered after a
   *  named step failed then carries the step's name (`STEP_PROBLEM_MEMBER`). */
  hasSteps = false,
): string {
  // A 403 never echoes the gate: the `requires` source is the model's
  // internals, so the body is the constant detail plus the `problem.forbidden`
  // code, and the gate stays in the `forbidden` log line.
  const forbiddenDetail = JSON.stringify(CONSTANT_FORBIDDEN_DETAIL);
  // The catalog code of each rejection class, spelled as a Java literal.
  const code = (cls: WireRejectionClass): string => javaLit(wireCode(cls));
  // A class whose body carries `params.type` (`wireParams`) reads the addressed
  // aggregate off the request path (`typed`).
  const typedIf = (cls: WireRejectionClass, problemExpr: string): string =>
    wireParams(cls).includes("type") ? `typed(${problemExpr}, request)` : problemExpr;
  // Structural-conflict statuses resolved through the `httpStatus` mapper
  // (expressible-builtins.md §3 / M-T3.4a): a literal 409 by default, or the
  // api's `httpStatus <Conflict> -> <Code>` override. Baked into the emitted Java
  // so the runtime arm and the OpenAPI declaration can't drift.
  const disallowedStatus = wireStatus("state-gate", structuralErrorStatuses);
  const uniquenessStatus = wireStatus("unique-conflict", structuralErrorStatuses);
  const referencedInUseStatus = wireStatus("referenced-in-use", structuralErrorStatuses);
  const concurrencyStatus = wireStatus("version-conflict", structuralErrorStatuses);
  // M-T5.20 — the domain floor and the `requires` denial resolve through the
  // same `httpStatus` map as the structural conflicts above, instead of the
  // same `httpStatus` map; the defaults are those same 422 / 403 literals.
  const domainStatus = wireStatus("domain-floor", structuralErrorStatuses);
  const forbiddenStatus = wireStatus("forbidden", structuralErrorStatuses);
  // The domain not-found rung — the ladder's last literal.  The FRAMEWORK 404
  // arm further down (`no route for <verb> <path>`) is a different concern and
  // stays literal, on this backend and on the other four.
  const notFoundStatus = wireStatus("not-found", structuralErrorStatuses);
  // Every title and fixed detail below is the fact's, resolved against the
  // api's `httpStatus` overrides.
  const title = (cls: WireRejectionClass): string =>
    javaLit(wireTitle(cls, structuralErrorStatuses));
  const fixed = (cls: WireRejectionClass): string => javaLit(wireFixedDetail(cls));
  const overflowStatus = wireStatus("arithmetic-overflow", structuralErrorStatuses);
  const fieldInvalid = wireStatus("field-invalid");
  // The aggregate a restrict violation concerns is read off the request path
  // (`/api/<route>/{id}`) at runtime; the generic subject is only the fallback
  // for a path no route segment names.
  const referencedFallback = javaLit(wireSentenceFor("referenced-in-use", "This resource"));
  const referencedDetail = "referencedDetail(request)";
  const danglingDetail = fixed("dangling-reference");
  const uniqueDetail = fixed("unique-conflict");
  const fieldInvalidProblem = `problem(${fieldInvalid}, ${title("field-invalid")}, ${fixed("field-invalid")}, ${code("field-invalid")}, request)`;
  // One handler, three integrity arms — emitted when ANY can fire.  Note
  // `hasReferencedDelete` implies `hasDanglingRef` (it requires that something
  // holds a reference, which is the whole of the dangling gate), so this is
  // `hasUniqueKeys || hasDanglingRef` in practice; both are named so the reason
  // each arm exists stays readable.
  const hasIntegrityHandler = hasUniqueKeys || hasReferencedDelete || hasDanglingRef;
  return lines(
    `package ${basePkg}.api;`,
    ``,
    `import java.util.stream.Collectors;`,
    ``,
    // The integrity handler (+ its import) is emitted when some aggregate declares
    // a `unique (...)` key OR a hard delete here can trip a still-referenced FK — a
    // project that can do neither stays byte-identical.
    // The optimistic-lock → 409 handler (+ its import) is emitted only when some
    // aggregate is `versioned` — a version-free project stays byte-identical.
    `import org.springframework.http.HttpStatus;`,
    `import org.springframework.http.MediaType;`,
    `import org.springframework.http.ProblemDetail;`,
    `import org.springframework.http.ResponseEntity;`,
    `import org.springframework.http.converter.HttpMessageNotReadableException;`,
    `import org.springframework.web.bind.MethodArgumentNotValidException;`,
    `import org.springframework.web.bind.annotation.ExceptionHandler;`,
    `import org.springframework.web.bind.annotation.RestControllerAdvice;`,
    `import org.springframework.web.context.request.WebRequest;`,
    `import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;`,
    ``,
    `import ${basePkg}.domain.common.AggregateNotFoundException;`,
    `import ${basePkg}.domain.common.DisallowedException;`,
    `import ${basePkg}.domain.common.DomainException;`,
    `import ${basePkg}.domain.common.NotImplementedException;`,
    savePreconditionProblems.length > 0 &&
      `import ${basePkg}.domain.common.SavePreconditionException;`,
    valueObjectInvariants && `import ${basePkg}.domain.common.ValueObjectInvariantException;`,
    `import ${basePkg}.domain.common.WireFormatException;`,
    `import ${basePkg}.domain.common.ForbiddenException;`,
    `import ${basePkg}.config.CatalogLog;`,
    `import ${basePkg}.config.HttpMetrics;`,
    `import ${basePkg}.config.RequestContext;`,
    ``,
    `@RestControllerAdvice`,
    `public class ApiExceptionAdvice {`,
    `    private final HttpMetrics httpMetrics;`,
    ``,
    `    public ApiExceptionAdvice(HttpMetrics httpMetrics) {`,
    `        this.httpMetrics = httpMetrics;`,
    `    }`,
    ``,
    // Wire-boundary validation (422): the per-command Spring Validators
    // (registered via @InitBinder, run at `@Valid @RequestBody`) reject through
    // `Errors.rejectValue(field, code, args, message)`, surfaced as
    // MethodArgumentNotValidException.  Each field error becomes one
    // `{pointer, message, code, params?}` entry: `message` stays English, `code`
    // is the catalog key a client localizes by (`field.<reason>`, or a rule's
    // own key) and `params` the values a named rule's message names.
    `    @ExceptionHandler(MethodArgumentNotValidException.class)`,
    `    public ResponseEntity<ProblemDetail> onValidation(MethodArgumentNotValidException e, WebRequest request) {`,
    `        CatalogLog.event(${javaLogEvent("domainError")}, "message", ${title("field-invalid")}, "status", ${fieldInvalid});`,
    `        httpMetrics.recordDomainFault("domain_error");`,
    `        var problem = ${fieldInvalidProblem};`,
    `        problem.setProperty("errors", e.getBindingResult().getFieldErrors().stream()`,
    `            .map(err -> {`,
    `                var pointer = pointerOf(err.getField());`,
    // An absent required field (`@NotNull` on the boxed record component) reads
    // the same on every backend (RS-39).
    `                var missing = "NotNull".equals(err.getCode());`,
    `                var message = missing ? ${javaMissingFieldMessage("pointer")} : err.getDefaultMessage();`,
    `                var code = fieldErrorCode(err);`,
    `                return entry(pointer, message, code, ruleParams(err, code));`,
    `            })`,
    `            .collect(Collectors.toList()));`,
    `        return respond(problem, ${fieldInvalid});`,
    `    }`,
    ``,
    // Spring's own constraint codes (\`NotNull\`, \`typeMismatch\`, \`Size\`…)
    // map onto the field reasons; a Loom rule already carries its catalog key.
    `    private static String fieldErrorCode(${javaRef("org.springframework.validation", "FieldError")} err) {`,
    `        var c = err.getCode();`,
    `        if (c == null) return ${javaLit(fieldCode("rule"))};`,
    `        if ("NotNull".equals(c)) return ${javaLit(fieldCode("missing"))};`,
    `        if ("typeMismatch".equals(c)) return ${javaLit(fieldCode("type-mismatch"))};`,
    `        if (c.startsWith("field.") || c.startsWith("problem.") || c.contains(".rule.")) return c;`,
    `        return ${javaLit(fieldCode("rule"))};`,
    `    }`,
    ``,
    // A named rule's values, and a field limit's bound, ride \`rejectValue\`'s
    // arguments as alternating name, value; Bean Validation's own arguments
    // lead with a resolvable, so they are never read as pairs.
    `    private static java.util.Map<String, Object> ruleParams(${javaRef("org.springframework.validation", "FieldError")} err, String code) {`,
    `        var args = err.getArguments();`,
    `        if (!(code.contains(".rule.") || code.startsWith("field.")) || args == null || args.length == 0 || !(args[0] instanceof String)) return null;`,
    `        var out = new java.util.LinkedHashMap<String, Object>();`,
    `        for (int i = 0; i + 1 < args.length; i += 2) out.put((String) args[i], args[i + 1]);`,
    `        return out;`,
    `    }`,
    ``,
    `    @ExceptionHandler(ForbiddenException.class)`,
    `    public ResponseEntity<ProblemDetail> onForbidden(ForbiddenException e, WebRequest request) {`,
    `        CatalogLog.event(${javaLogEvent("forbidden")}, "message", e.getMessage(), "status", ${forbiddenStatus});`,
    `        httpMetrics.recordDomainFault("forbidden");`,
    `        return respond(problem(${forbiddenStatus}, ${title("forbidden")}, ${forbiddenDetail}, ${code("forbidden")}, request), ${forbiddenStatus});`,
    `    }`,
    ``,
    // The WIRE-FORMAT tier (M-T6.48): the bytes never parsed, so nothing about
    // the DOMAIN was violated — it is the same tier as a rejected body field
    // (`MethodArgumentNotValidException`) and answers the same 422 with the
    // same `errors[]` shape, carrying the pointer the exception brought with
    // it. Before this arm a malformed money string threw `NumberFormatException`
    // out of the service, fell past the 4xx branch of `onUnhandled`, and
    // answered 500 — the fourth instance of this file's recurring bug, a CLIENT
    // fault reported as a server fault.
    `    @ExceptionHandler(WireFormatException.class)`,
    `    public ResponseEntity<ProblemDetail> onWireFormat(WireFormatException e, WebRequest request) {`,
    `        CatalogLog.event("domain_error", "warn", "message", e.getMessage(), "status", ${fieldInvalid});`,
    `        httpMetrics.recordDomainFault("domain_error");`,
    `        var problem = ${fieldInvalidProblem};`,
    `        problem.setProperty("errors", java.util.List.of(entry(e.getPointer(), e.getMessage(), e.getCode(), e.getParams())));`,
    `        return respond(problem, ${fieldInvalid});`,
    `    }`,
    ``,
    // M-T5.1 — a value object refused INSIDE a domain body: the domain-floor
    // status plus one RFC 7807 errors[] entry.  Pointer "" (the whole request —
    // the body computed the value, so it names no request member), the rule's
    // message, and for a named rule its identity-key code, resolved through
    // the same bundle the wire rung uses.  Spring dispatches to the MOST
    // specific handler, so this wins over `onDomain` for the subclass.
    // M-T5.1 + M-T1.11 (c) — ONE errors[]-entry serializer for both
    // domain-floor refusals a client can bind: the value object refused inside a
    // body (pointer "") and, with the code carriage on, a NAMED invariant /
    // check / precondition (the rule's own pointer).  The message resolves
    // through the same bundle the wire rung uses.
    ...(valueObjectInvariants || domainFloorCodes
      ? [
          `    private ResponseEntity<ProblemDetail> domainFloorWithEntry(DomainException e, String ruleCode, java.util.Map<String, Object> ruleParams, String pointer, WebRequest request) {`,
          `        CatalogLog.event(${javaLogEvent("domainError")}, "message", e.getMessage(), "status", ${domainStatus});`,
          `        httpMetrics.recordDomainFault("domain_error");`,
          // The body's own code is the rule's: its \`detail\` is the rule's text.
          `        var code = ruleCode == null ? ${code("domain-floor")} : ruleCode;`,
          `        var problem = problem(${domainStatus}, ${title("domain-floor")}, e.getMessage(), code, request);`,
          `        params(problem, ruleParams);`,
          `        problem.setProperty("errors", java.util.List.of(entry(pointer, e.getMessage(), code, ruleParams)));`,
          `        return respond(problem, ${domainStatus});`,
          `    }`,
          ``,
        ]
      : []),
    // Spring dispatches to the MOST specific handler, so this wins over
    // `onDomain` for the subclass.
    ...(valueObjectInvariants
      ? [
          `    @ExceptionHandler(ValueObjectInvariantException.class)`,
          `    public ResponseEntity<ProblemDetail> onValueObjectInvariant(ValueObjectInvariantException e, WebRequest request) {`,
          `        return domainFloorWithEntry(e, e.getRuleCode(), e.getRuleParams(), "", request);`,
          `    }`,
          ``,
        ]
      : []),
    `    @ExceptionHandler(DomainException.class)`,
    `    public ResponseEntity<ProblemDetail> onDomain(DomainException e, WebRequest request) {`,
    // RS-15 (owner decision, 2026-07-29): a domain-floor rejection — a tripped
    // `precondition`, a violated `invariant` — is 422 by DEFAULT.  The request
    // is well-formed; the domain refuses it on SEMANTIC grounds, which is what
    // RFC 9110 reserves 422 for.  400 stays for a malformed/unparseable
    // request.  M-T5.20 makes the rung remappable via `httpStatus DomainError
    // -> <Code>`, resolved through the SAME map every structural conflict
    // uses, so the runtime arm and its OpenAPI declaration can't drift.
    ...(domainFloorCodes
      ? [
          `        if (e.getRuleCode() != null) return domainFloorWithEntry(e, e.getRuleCode(), e.getRuleParams(), e.getPointer() == null ? "" : e.getPointer(), request);`,
        ]
      : []),
    `        CatalogLog.event(${javaLogEvent("domainError")}, "message", e.getMessage(), "status", ${domainStatus});`,
    `        httpMetrics.recordDomainFault("domain_error");`,
    `        return respond(problem(${domainStatus}, ${title("domain-floor")}, e.getMessage(), ${code("domain-floor")}, request), ${domainStatus});`,
    `    }`,
    ``,
    // RS-48: the `Math.*Exact` calls a checked integer `+ - *` renders throw
    // `ArithmeticException("integer overflow" | "long overflow")` — the domain
    // floor's 422 with the fact's fixed sentence.  Any other ArithmeticException
    // (a BigDecimal division by zero) is not modelled and keeps the catch-all.
    `    @ExceptionHandler(ArithmeticException.class)`,
    `    public ResponseEntity<ProblemDetail> onArithmetic(ArithmeticException e, WebRequest request) {`,
    `        if (!"integer overflow".equals(e.getMessage()) && !"long overflow".equals(e.getMessage())) return onUnhandled(e, request);`,
    `        CatalogLog.event(${javaLogEvent("domainError")}, "message", e.getMessage(), "status", ${overflowStatus});`,
    `        httpMetrics.recordDomainFault("domain_error");`,
    `        return respond(problem(${overflowStatus}, ${title("arithmetic-overflow")}, ${fixed("arithmetic-overflow")}, ${code("arithmetic-overflow")}, request), ${overflowStatus});`,
    `    }`,
    ``,
    `    @ExceptionHandler(DisallowedException.class)`,
    `    public ResponseEntity<ProblemDetail> onDisallowed(DisallowedException e, WebRequest request) {`,
    `        CatalogLog.event(${javaLogEvent("disallowed")}, "message", e.getMessage(), "status", ${disallowedStatus});`,
    `        httpMetrics.recordDomainFault("disallowed");`,
    `        return respond(${typedIf("state-gate", `problem(${disallowedStatus}, ${title("state-gate")}, e.getMessage(), ${code("state-gate")}, request)`)}, ${disallowedStatus});`,
    `    }`,
    ``,
    `    @ExceptionHandler(NotImplementedException.class)`,
    `    public ResponseEntity<ProblemDetail> onNotImplemented(NotImplementedException e, WebRequest request) {`,
    `        CatalogLog.event(${javaLogEvent("internalError")}, "error", e.getMessage(), "status", ${wireStatus("not-implemented")});`,
    `        return respond(problem(${wireStatus("not-implemented")}, ${title("not-implemented")}, ${fixed("not-implemented")}, ${code("not-implemented")}, request), ${wireStatus("not-implemented")});`,
    `    }`,
    ``,
    hasIntegrityHandler && [
      `    @ExceptionHandler(${DATA_INTEGRITY}.class)`,
      `    public ResponseEntity<ProblemDetail> onConflict(${DATA_INTEGRITY} e, WebRequest request) {`,
      `        // A DB constraint tripped; Spring translates it to DataIntegrityViolationException.`,
      `        // Discriminate by Postgres SQLState.  The two FK arms are told apart by`,
      `        // the code alone: a cross-aggregate \`X id\` FK is \`ON DELETE RESTRICT\`, so`,
      `        // a still-referenced DELETE raises \`restrict_violation\` (23001) while a`,
      `        // write naming a reference row that is ABSENT raises`,
      `        // \`foreign_key_violation\` (23503).  Keying the still-referenced arm on`,
      `        // 23503 is why it never fired here and a delete fell through to the`,
      `        // unique-violation arm, answering a conflict about values that already`,
      `        // exist.  \`unique (...)\` is 23505 and is the only conflict this arm`,
      `        // answers; any other SQLState (a 23514 check violation, a 23502 not-null)`,
      `        // is not a uniqueness clash and takes the catch-all 500, as on node and .NET.`,
      // Postgres raises 23503 for a still-referenced DELETE under ON DELETE
      // RESTRICT too, so a 23503 on a DELETE request is the referenced arm; a
      // DELETE never writes a reference, so it cannot be the dangling one.
      hasReferencedDelete &&
        `        if (${JSON.stringify(PG_RESTRICT_VIOLATION)}.equals(sqlState(e)) || (${JSON.stringify(PG_FOREIGN_KEY_VIOLATION)}.equals(sqlState(e)) && isDelete(request))) {`,
      hasReferencedDelete &&
        `            CatalogLog.event(${javaLogEvent("conflict")}, "message", ${referencedDetail}, "status", ${referencedInUseStatus});`,
      hasReferencedDelete && `            httpMetrics.recordDomainFault("conflict");`,
      hasReferencedDelete &&
        `            return respond(${typedIf("referenced-in-use", `problem(${referencedInUseStatus}, ${title("referenced-in-use")}, ${referencedDetail}, ${code("referenced-in-use")}, request)`)}, ${referencedInUseStatus});`,
      hasReferencedDelete && `        }`,
      // A reference that is absent is a well-formed request refused on SEMANTIC
      // grounds — the domain floor (422 by default), which every write route
      // already declares — not a conflict with state that exists.
      hasDanglingRef &&
        `        if (${JSON.stringify(PG_FOREIGN_KEY_VIOLATION)}.equals(sqlState(e))) {`,
      hasDanglingRef &&
        `            CatalogLog.event(${javaLogEvent("domainError")}, "message", ${danglingDetail}, "status", ${domainStatus});`,
      hasDanglingRef && `            httpMetrics.recordDomainFault("domain_error");`,
      hasDanglingRef &&
        `            return respond(${typedIf("dangling-reference", `problem(${domainStatus}, ${title("dangling-reference")}, ${danglingDetail}, ${code("dangling-reference")}, request)`)}, ${domainStatus});`,
      hasDanglingRef && `        }`,
      `        if (!${JSON.stringify(PG_UNIQUE_VIOLATION)}.equals(sqlState(e))) return onUnhandled(e, request);`,
      `        CatalogLog.event(${javaLogEvent("disallowed")}, "message", ${uniqueDetail}, "status", ${uniquenessStatus});`,
      `        httpMetrics.recordDomainFault("disallowed");`,
      `        return respond(${typedIf("unique-conflict", `problem(${uniquenessStatus}, ${title("unique-conflict")}, ${uniqueDetail}, ${code("unique-conflict")}, request)`)}, ${uniquenessStatus});`,
      `    }`,
      ``,
    ],
    readsIfMatch && [
      `    @ExceptionHandler(IfMatch.Malformed.class)`,
      `    public ResponseEntity<ProblemDetail> onMalformedIfMatch(IfMatch.Malformed e, WebRequest request) {`,
      `        CatalogLog.event(${javaLogEvent("clientError")}, "error", e.getMessage(), "status", ${wireStatus("malformed-if-match")});`,
      `        return respond(problem(${wireStatus("malformed-if-match")}, ${title("malformed-if-match")}, e.getMessage(), ${code("malformed-if-match")}, request), ${wireStatus("malformed-if-match")});`,
      `    }`,
      ``,
    ],
    hasVersioned && [
      `    @ExceptionHandler(org.springframework.orm.ObjectOptimisticLockingFailureException.class)`,
      `    public ResponseEntity<ProblemDetail> onConcurrencyConflict(${javaRef("org.springframework.orm", "ObjectOptimisticLockingFailureException")} e, WebRequest request) {`,
      `        // A \`versioned\` aggregate's optimistic-lock check failed — either the`,
      `        // client's If-Match expected version was stale (think-time CAS) or the`,
      `        // load→save window lost a race (the repository's guarded version bump`,
      `        // matched zero rows — write-time CAS).`,
      `        // Return a friendly 409 instead of leaking a 500.  RS-40: the detail`,
      `        // names the aggregate and the row — every raise site passes`,
      `        // (<Aggregate>.class, id.value()).`,
      `        String detail = ${javaSentence("version-conflict", '(e.getPersistentClass() != null ? e.getPersistentClass().getSimpleName() : e.getPersistentClassName()) + " " + e.getIdentifier()')};`,
      `        CatalogLog.event(${javaLogEvent("conflict")}, "message", detail, "status", ${concurrencyStatus});`,
      `        httpMetrics.recordDomainFault("conflict");`,
      `        return respond(${typedIf("version-conflict", `problem(${concurrencyStatus}, ${title("version-conflict")}, detail, ${code("version-conflict")}, request)`)}, ${concurrencyStatus});`,
      `    }`,
      ``,
    ],
    savePreconditionProblems.length > 0 && [
      `    @ExceptionHandler(SavePreconditionException.class)`,
      `    public ResponseEntity<ProblemDetail> onSavePrecondition(SavePreconditionException e, WebRequest request) {`,
      `        // The guarded write matched no row: answer the declared error at its resolved status.`,
      `        var d = switch (e.error()) {`,
      ...savePreconditionProblems.map(
        (p) =>
          `            case ${javaLit(p.error)} -> new String[] { "${p.status}", ${javaLit(p.type)}, ${javaLit(p.title)}, ${javaLit(p.detail)}, ${javaLit(p.code)} };`,
      ),
      `            default -> new String[] { "${savePreconditionProblems[0]!.status}", ${javaLit(savePreconditionProblems[0]!.type)}, ${javaLit(savePreconditionProblems[0]!.title)}, ${javaLit(savePreconditionProblems[0]!.detail)}, ${javaLit(savePreconditionProblems[0]!.code)} };`,
      `        };`,
      `        int status = Integer.parseInt(d[0]);`,
      `        CatalogLog.event(${javaLogEvent("conflict")}, "message", d[3], "status", status);`,
      `        httpMetrics.recordDomainFault("conflict");`,
      `        var problem = problem(status, d[2], d[3], d[4], request);`,
      `        problem.setProperty("type", d[1]);`,
      `        return respond(problem, status);`,
      `    }`,
      ``,
    ],
    `    @ExceptionHandler(AggregateNotFoundException.class)`,
    `    public ResponseEntity<ProblemDetail> onNotFound(AggregateNotFoundException e, WebRequest request) {`,
    `        CatalogLog.event(${javaLogEvent("notFound")}, "status", ${notFoundStatus});`,
    `        httpMetrics.recordDomainFault("not_found");`,
    `        return respond(${typedIf("not-found", `problem(${notFoundStatus}, ${title("not-found")}, e.getMessage(), ${code("not-found")}, request)`)}, ${notFoundStatus});`,
    `    }`,
    ``,
    // An integral body field past its Java type's range (`{"n": 3000000000}`
    // for an `int`) is not a malformed body: the JSON parsed, one FIELD's value
    // does not fit.  Jackson refuses it while binding, as an
    // InputCoercionException carrying the field's path, so it surfaces here
    // rather than at Bean Validation — and the answer is the wire-validation
    // 422 at that field with the cross-backend range sentence (RS-42), the
    // same body node, python, .NET and elixir send.  Every other unreadable
    // body stays the 400.
    `    @ExceptionHandler(HttpMessageNotReadableException.class)`,
    `    public ResponseEntity<ProblemDetail> onUnreadable(HttpMessageNotReadableException e, WebRequest request) {`,
    `        var overflow = integerOverflowPointer(e);`,
    `        if (overflow != null) {`,
    `            return onWireFormat(new WireFormatException(overflow, ${javaLit(fieldFixedMessage("integer-range"))}, ${javaLit(fieldCode("integer-range"))}, java.util.Map.of("min", ${INTEGER_RANGE_PARAMS.min}, "max", ${INTEGER_RANGE_PARAMS.max})), request);`,
    `        }`,
    `        var badId = malformedIdPointer(e);`,
    `        if (badId != null) {`,
    `            return onWireFormat(new WireFormatException(badId, ${javaLit(fieldFixedMessage("malformed-id"))}, ${javaLit(fieldCode("malformed-id"))}, null), request);`,
    `        }`,
    `        return respond(problem(${wireStatus("malformed-body")}, ${title("malformed-body")}, ${fixed("malformed-body")}, ${code("malformed-body")}, request), ${wireStatus("malformed-body")});`,
    `    }`,
    ``,
    // A body `X id` that is not a uuid (`{"agent":"nope"}`) is well-formed JSON
    // with one refused FIELD value — `malformed-id`, a `field-invalid` 422 at
    // its pointer (wirePolicy), never the syntax-error 400.
    `    /** The RFC 6901 pointer of the uuid field Jackson refused as malformed,`,
    `     *  or null when the failure is anything else (a real syntax error). */`,
    `    private static String malformedIdPointer(Throwable e) {`,
    `        boolean badUuid = false;`,
    `        java.util.List<tools.jackson.core.JacksonException.Reference> path = java.util.List.of();`,
    `        for (Throwable t = e; t != null; t = t.getCause() == t ? null : t.getCause()) {`,
    `            if (t instanceof tools.jackson.databind.exc.InvalidFormatException ife`,
    `                    && java.util.UUID.class.equals(ife.getTargetType())) badUuid = true;`,
    `            if (t instanceof tools.jackson.core.JacksonException je && je.getPath().size() > path.size()) {`,
    `                path = je.getPath();`,
    `            }`,
    `        }`,
    `        return badUuid && !path.isEmpty() ? pointerOfPath(path) : null;`,
    `    }`,
    ``,
    `    private static String pointerOfPath(java.util.List<tools.jackson.core.JacksonException.Reference> path) {`,
    `        var out = new StringBuilder();`,
    `        for (var ref : path) {`,
    `            var seg = ref.getPropertyName() != null ? ref.getPropertyName() : String.valueOf(ref.getIndex());`,
    `            out.append('/').append(seg.replace("~", "~0").replace("/", "~1"));`,
    `        }`,
    `        return out.toString();`,
    `    }`,
    ``,
    `    /** The RFC 6901 pointer of the integral field Jackson refused as out of`,
    `     *  range, or null when the failure is anything else.  The path is read`,
    `     *  off whichever exception in the cause chain carries the longest one —`,
    `     *  Jackson prepends each enclosing property to the exception it throws. */`,
    `    private static String integerOverflowPointer(Throwable e) {`,
    `        boolean coercion = false;`,
    `        java.util.List<tools.jackson.core.JacksonException.Reference> path = java.util.List.of();`,
    `        for (Throwable t = e; t != null; t = t.getCause() == t ? null : t.getCause()) {`,
    `            if (t instanceof tools.jackson.core.exc.InputCoercionException) coercion = true;`,
    `            if (t instanceof tools.jackson.core.JacksonException je && je.getPath().size() > path.size()) {`,
    `                path = je.getPath();`,
    `            }`,
    `        }`,
    `        return coercion && !path.isEmpty() ? pointerOfPath(path) : null;`,
    `    }`,
    ``,
    // A path `{id}` / typed query param that will not CONVERT — `GET
    // /api/orders/not-a-uuid` against `@PathVariable UUID id`.  Spring raises
    // MethodArgumentTypeMismatchException, which — measured on a booted app,
    // not assumed — does NOT implement `ErrorResponse`, so the 4xx branch of
    // `onUnhandled` below never saw it and the catch-all answered
    // `500 "internal"`: a CLIENT fault reported as a server fault, telling the
    // caller to retry a request that can never succeed.
    //
    // `errorStatuses("getById")` PUBLISHES 422 for exactly this failure ("a
    // path `{id}` is parsed as a uuid … and a failure answers the same 422 the
    // body tier does", src/ir/util/openapi-errors.ts), and Hono's
    // `defaultHook` / .NET's `InvalidModelStateResponseFactory` already answer
    // it.  A request-part parse failure is the wire-validation tier on every
    // backend; keep it there on Java too, with the same `errors[]` pointer
    // shape the body tier emits (`/id`, not the whole document).
    ...javaQueryMismatchMessageFn(),
    ``,
    `    @ExceptionHandler(MethodArgumentTypeMismatchException.class)`,
    `    public ResponseEntity<ProblemDetail> onParamTypeMismatch(MethodArgumentTypeMismatchException e, WebRequest request) {`,
    `        CatalogLog.event("domain_error", "warn", "message", ${title("field-invalid")}, "status", ${fieldInvalid});`,
    `        httpMetrics.recordDomainFault("domain_error");`,
    `        var problem = ${fieldInvalidProblem};`,
    `        var required = e.getRequiredType();`,
    `        // A path/query id that is not a uuid reads the fact's malformed-id message;`,
    `        // any other value that does not parse reads its kind's ruled sentence.`,
    `        var isId = java.util.UUID.class.equals(required);`,
    `        var message = isId ? ${javaLit(fieldFixedMessage("malformed-id"))} : queryMismatchMessage(required);`,
    `        var code = isId ? ${javaLit(fieldCode("malformed-id"))} : ${javaLit(fieldCode("type-mismatch"))};`,
    `        // An int value that IS an integer but does not fit int32 is the shared`,
    `        // integer-range refusal, with its bounds.`,
    `        var raw = e.getValue() == null ? null : e.getValue().toString();`,
    `        if ((int.class.equals(required) || Integer.class.equals(required)) && raw != null) {`,
    `            try {`,
    `                new java.math.BigInteger(raw);`,
    `                problem.setProperty("errors", java.util.List.of(entry(pointerOf(e.getName()), ${javaLit(fieldFixedMessage("integer-range"))}, ${javaLit(fieldCode("integer-range"))}, java.util.Map.of("min", ${INTEGER_RANGE_PARAMS.min}, "max", ${INTEGER_RANGE_PARAMS.max}))));`,
    `                return respond(problem, ${fieldInvalid});`,
    `            } catch (NumberFormatException notAnInteger) {`,
    `                // not an integer at all: the type mismatch below`,
    `            }`,
    `        }`,
    `        problem.setProperty("errors", java.util.List.of(entry(pointerOf(e.getName()), message, code, null)));`,
    `        return respond(problem, ${fieldInvalid});`,
    `    }`,
    ``,
    // A PAGED BOUND REFUSED — `GET /api/customers?pageSize=0`, outside the
    // `@Min(1)`/`@Max(500)` that `JAVA_PAGED_QUERY_PARAMS` both publishes and
    // enforces.  Spring raises HandlerMethodValidationException, which — unlike
    // the two arms below — DOES implement `ErrorResponse`, carrying 400.  So it
    // was answered correctly-shaped but with the WRONG STATUS: the other four
    // backends all answer 422 for the same request (`z.coerce.number().min(1)`
    // → Hono's `defaultHook`; `Query(ge=1, le=…)` → FastAPI's
    // RequestValidationError; `[Range(1, …)]` → .NET's
    // `InvalidModelStateResponseFactory`), and java's OWN published contract
    // declares 200 + 422 on these routes and no 400.
    //
    // A rejected query parameter is the WIRE-VALIDATION tier on every backend —
    // the same tier as a malformed path `{id}` (the arm below) and a body field
    // (`MethodArgumentNotValidException`, above).  It answers that tier's 422
    // here too, with the same `errors[]` pointer shape, so one client ACL
    // handles all three (schemathesis F25).
    //
    // NOT to be confused with the malformed-query arm that follows: THAT one is
    // an UNPARSEABLE request (400 is right, and stays), this one is a
    // well-formed request carrying an out-of-contract value.
    `    @ExceptionHandler(org.springframework.web.method.annotation.HandlerMethodValidationException.class)`,
    `    public ResponseEntity<ProblemDetail> onParamValidation(org.springframework.web.method.annotation.HandlerMethodValidationException e, WebRequest request) {`,
    `        CatalogLog.event("domain_error", "warn", "message", ${title("field-invalid")}, "status", ${fieldInvalid});`,
    `        httpMetrics.recordDomainFault("domain_error");`,
    `        var problem = ${fieldInvalidProblem};`,
    `        var entries = new java.util.ArrayList<java.util.Map<String, Object>>();`,
    `        for (var result : e.getParameterValidationResults()) {`,
    // `getParameterName()` needs javac's `-parameters`, which Spring Boot's
    // Gradle plugin sets by default (and the controllers rely on already —
    // their `@RequestParam` declarations name no value). Guarded anyway so a
    // toolchain that drops the flag degrades to the whole-document pointer
    // rather than emitting `/null`.
    `            var name = result.getMethodParameter().getParameterName();`,
    `            for (var err : result.getResolvableErrors()) {`,
    `                entries.add(entry(pointerOf(name != null ? name : ""), err.getDefaultMessage() != null ? err.getDefaultMessage() : "Invalid value.", ${javaLit(fieldCode("rule"))}, null));`,
    `            }`,
    `        }`,
    `        problem.setProperty("errors", entries);`,
    `        return respond(problem, ${fieldInvalid});`,
    `    }`,
    ``,
    // A MALFORMED QUERY STRING — `GET /api/customers?=%C3%A0`, a parameter with
    // an empty name.  Tomcat refuses to parse the chunk and throws
    // `InvalidParameterException` out of the first `getParameter()` call, which
    // on a paged read is Spring's own argument resolution.  It extends
    // IllegalStateException and does NOT implement `ErrorResponse`, so — exactly
    // like MethodArgumentTypeMismatchException above — it fell past the 4xx
    // branch of `onUnhandled` and the catch-all answered `500 "internal"`: the
    // third instance of this file's recurring bug, a CLIENT fault reported as a
    // server fault (schemathesis F24, `not_a_server_error` on every paged
    // collection read).
    //
    // Measured on a booted backend, not assumed: `GET /api/customers?=%C3%A0`
    // → 500 before this arm, 400 after; `?pageSize=467` (in-contract, and the
    // other half of the fuzzer's repro) answers 200 either way, so the declared
    // `@Max` bound is not involved.
    //
    // Tomcat has already decided the status — `getErrorCode()` is the 400 it
    // would have sent itself — so take it rather than hardcoding one, and fall
    // back to 400 if a future version leaves it unset.  The type is named
    // fully-qualified (no import added, as with the validation annotations in
    // common.ts); `spring-boot-starter-web` is emitted unconditionally and
    // brings Tomcat, so the class is always on the classpath.
    `    @ExceptionHandler(org.apache.tomcat.util.http.InvalidParameterException.class)`,
    `    public ResponseEntity<ProblemDetail> onMalformedQuery(org.apache.tomcat.util.http.InvalidParameterException e, WebRequest request) {`,
    `        var status = e.getErrorCode() >= 400 ? e.getErrorCode() : ${wireStatus("malformed-body")};`,
    `        var reason = HttpStatus.valueOf(status).getReasonPhrase();`,
    `        CatalogLog.event(${javaLogEvent("clientError")}, "error", "Malformed query string", "status", status);`,
    `        return respond(problem(status, reason, "Malformed query string", ${code("malformed-body")}, request), status);`,
    `    }`,
    ``,
    `    @ExceptionHandler(Exception.class)`,
    `    public ResponseEntity<ProblemDetail> onUnhandled(Exception e, WebRequest request) {`,
    // Spring's OWN framework exceptions are CLIENT errors carrying their own
    // 4xx: a wrong verb (HttpRequestMethodNotSupportedException → 405), an
    // unsupported Content-Type (415), a missing query parameter (400), an
    // unknown path (NoResourceFoundException → 404).  Every one of them
    // implements `ErrorResponse` and knows its status.
    //
    // Without this branch they fell through to the catch-all below and were
    // answered `500 "internal"` — telling a caller who used the wrong verb
    // that the SERVER broke and the request is worth retrying.  Measured on a
    // booted backend: `PUT /api/items` → 500.  The other four answer a 4xx.
    //
    // Matching on the INTERFACE rather than enumerating the concrete types
    // keeps this correct for the framework exceptions we did not think of,
    // and for the ones Spring adds later.
    `        if (e instanceof org.springframework.web.ErrorResponse er) {`,
    `            var status = er.getStatusCode().value();`,
    `            var reason = HttpStatus.valueOf(status).getReasonPhrase();`,
    // `getBody().getDetail()` is Spring's own human-readable explanation
    // ("Method 'PUT' is not supported."); it is null for a few, hence the
    // fall back to the reason phrase so `detail` is never absent.
    // RFC 7807 asks `detail` for an explanation specific to THIS occurrence.
    // Spring's own is specific for most faults, but the two ROUTING misses get
    // the wording the cross-backend wire golden pins — those are the entries
    // every backend produces, so they are the ones that have to agree.
    // `WebRequest` carries neither the URI nor the verb — those are
    // `HttpServletRequest`, reached through the servlet-flavoured subtype the
    // MVC stack always passes here.  Fully qualified so the advice's import
    // block stays as it was.
    `            var servletRequest =`,
    `                ((org.springframework.web.context.request.ServletWebRequest) request).getRequest();`,
    `            var path = servletRequest.getRequestURI();`,
    `            var detail = switch (status) {`,
    `                case ${wireStatus("no-route")} -> ${javaSentence("no-route", 'servletRequest.getMethod() + " " + path')};`,
    `                case ${wireStatus("method-not-allowed")} -> "method " + servletRequest.getMethod() + " is not supported for " + path;`,
    `                case ${wireStatus("unsupported-media-type")} -> ${fixed("unsupported-media-type")};`,
    `                default -> er.getBody().getDetail() != null ? er.getBody().getDetail() : reason;`,
    `            };`,
    `            CatalogLog.event(${javaLogEvent("clientError")}, "error", detail, "status", status);`,
    // F26 — `ErrorResponse.getHeaders()` is where the framework puts the
    // SEMANTICS of a refusal: `Allow` on a 405 (RFC 9110 15.5.6 makes it a
    // MUST), `WWW-Authenticate` on a 401. Re-wrapping the body in our own
    // ResponseEntity dropped them, so every 405 this backend answered — on
    // every operation, `/health` and `/ready` included — told the caller it had
    // used the wrong verb without ever naming a right one. Forwarded verbatim;
    // node, python and .NET have always sent them.
    `            return respond(problem(status, reason, detail, frameworkCode(status), request), status, er.getHeaders());`,
    `        }`,
    `        CatalogLog.event(${javaLogEvent("internalError")}, "error", e.getMessage(), "status", ${wireStatus("internal")});`,
    `        e.printStackTrace();`,
    `        var problem = problem(${wireStatus("internal")}, ${title("internal")}, ${fixed("internal")}, ${code("internal")}, request);`,
    `        problem.setProperty("params", java.util.Map.of("requestId", String.valueOf(RequestContext.correlationId())));`,
    `        return respond(problem, ${wireStatus("internal")});`,
    `    }`,
    ``,
    // RS-9 — the RFC 7807 `type` member must be PRESENT and "about:blank",
    // matching node/dotnet/python/elixir byte-for-byte.  Spring's
    // ProblemDetailJacksonMixin annotates getType() @JsonInclude(NON_DEFAULT),
    // so the default about:blank URI is silently DROPPED from the body — legal
    // per RFC 9457 (absent means about:blank) but a cross-backend divergence
    // the wire golden fails on.  Writing it through setProperty routes it via
    // the mixin's @JsonAnyGetter instead, which has no such suppression; the
    // suppressed getType() is why this cannot produce a duplicate key.
    // (`instance` needs no such help — Spring's message converter fills a null
    // instance with the request URI on the way out.)
    // Package-private, not private: `StaticSubpathMethodFilter` renders its
    // 405 through this very factory, so the guard's envelope cannot drift from
    // the framework-miss envelope beside it.
    // Every body carries `code` — the catalog key a client localizes the
    // refusal by (`problem.<class>`, or a rule's / declared error's own key).
    // `title` and `detail` stay English for API callers and logs.
    `    static ProblemDetail problem(int status, String title, String detail, String code, WebRequest request) {`,
    `        var problem = ProblemDetail.forStatus(HttpStatus.valueOf(status));`,
    `        problem.setTitle(title);`,
    `        problem.setDetail(detail);`,
    `        problem.setProperty("type", "about:blank");`,
    `        problem.setProperty("code", code);`,
    `        return problem;`,
    `    }`,
    ``,
    // The catalog code of a refusal the framework raised, by its status.
    `    private static String frameworkCode(int status) {`,
    `        return switch (status) {`,
    `            case ${wireStatus("no-route")} -> ${code("no-route")};`,
    `            case ${wireStatus("method-not-allowed")} -> ${code("method-not-allowed")};`,
    `            case ${wireStatus("unsupported-media-type")} -> ${code("unsupported-media-type")};`,
    `            case ${wireStatus("malformed-body")} -> ${code("malformed-body")};`,
    `            case ${wireStatus("unauthenticated")} -> ${code("unauthenticated")};`,
    `            case ${wireStatus("forbidden")} -> ${code("forbidden")};`,
    `            case ${wireStatus("field-invalid")} -> ${code("field-invalid")};`,
    `            default -> ${code("internal")};`,
    `        };`,
    `    }`,
    ``,
    // A refusal's `params` member, present only when it names values.
    `    private static void params(ProblemDetail problem, java.util.Map<String, Object> params) {`,
    `        if (params != null && !params.isEmpty()) problem.setProperty("params", params);`,
    `    }`,
    ``,
    // The aggregate each `/api/<segment>` route serves: a refusal answered for
    // one carries its identity key as `params.type`.
    `    private static final java.util.Map<String, String> AGGREGATE_TYPES = java.util.Map.ofEntries(`,
    ...routeTypes.map(
      ([seg, type], i) =>
        `        java.util.Map.entry(${javaLit(seg)}, ${javaLit(type)})${i < routeTypes.length - 1 ? "," : ""}`,
    ),
    `    );`,
    ``,
    `    /** \`problem\` with \`params.type\` when the request path addresses an aggregate. */`,
    `    private static ProblemDetail typed(ProblemDetail problem, WebRequest request) {`,
    `        if (request instanceof org.springframework.web.context.request.ServletWebRequest sw) {`,
    `            var segments = sw.getRequest().getRequestURI().split("/");`,
    `            var at = segments.length > 1 && "api".equals(segments[1]) ? 2 : 1;`,
    `            var type = segments.length > at ? AGGREGATE_TYPES.get(segments[at]) : null;`,
    `            if (type != null) params(problem, java.util.Map.<String, Object>of("type", type));`,
    `        }`,
    `        return problem;`,
    `    }`,
    ``,
    // One \`errors[]\` entry: pointer, English message, catalog code, params.
    `    private static java.util.Map<String, Object> entry(String pointer, String message, String code, java.util.Map<String, Object> params) {`,
    `        var entry = new java.util.LinkedHashMap<String, Object>();`,
    `        entry.put("pointer", pointer);`,
    `        entry.put("message", message);`,
    `        entry.put("code", code);`,
    `        if (params != null && !params.isEmpty()) entry.put("params", params);`,
    `        return entry;`,
    `    }`,
    ``,
    `    private static ResponseEntity<ProblemDetail> respond(ProblemDetail problem, int status) {`,
    `        return respond(problem, status, org.springframework.http.HttpHeaders.EMPTY);`,
    `    }`,
    ``,
    // The header-carrying arm. Content-Type is set AFTER the framework's own
    // headers so a stray one can never displace application/problem+json.
    `    private static ResponseEntity<ProblemDetail> respond(`,
    `            ProblemDetail problem, int status, org.springframework.http.HttpHeaders headers) {`,
    ...(hasSteps
      ? [
          `        var request = org.springframework.web.context.request.RequestContextHolder.getRequestAttributes();`,
          `        if (request != null && request.getAttribute(${JSON.stringify(STEP_REQUEST_ATTRIBUTE)}, org.springframework.web.context.request.RequestAttributes.SCOPE_REQUEST) instanceof String step) {`,
          `            problem.setProperty(${JSON.stringify(STEP_PROBLEM_MEMBER)}, step);`,
          `        }`,
        ]
      : []),
    `        return ResponseEntity.status(status)`,
    `            .headers(headers)`,
    `            .contentType(MediaType.APPLICATION_PROBLEM_JSON)`,
    `            .body(problem);`,
    `    }`,
    ``,
    // RFC 6901 JSON pointer for a Spring binding path (M-T9.25 / F1
    // nested-errors-pointer-shape).  Spring spells a nested VO-collection
    // violation `lineTotals[0].unitPrice` — Java property-path notation, NOT a
    // pointer — so a nested `errors[]` entry shipped `/lineTotals[0].unitPrice`
    // while .NET/node/python all shipped `/lineTotals/0/unitPrice` for the same
    // model.  Split on `.`, turn each `[i]` indexer into its own numeric
    // segment, and apply the RFC 6901 escapes (`~` → `~0`, `/` → `~1`) inside
    // each segment.  Java record components are already camelCase, so (unlike
    // .NET's `PointerOf`) no case conversion is needed.  Empty input → the
    // empty pointer (the whole document).
    `    private static String pointerOf(String path) {`,
    `        if (path == null || path.isEmpty()) return "";`,
    `        var segments = new java.util.ArrayList<String>();`,
    `        for (var dotPart : path.split("\\\\.", -1)) {`,
    `            int idx = 0;`,
    `            while (idx < dotPart.length()) {`,
    `                int bracket = dotPart.indexOf('[', idx);`,
    `                if (bracket < 0) {`,
    `                    segments.add(dotPart.substring(idx));`,
    `                    break;`,
    `                }`,
    `                if (bracket > idx) segments.add(dotPart.substring(idx, bracket));`,
    `                int close = dotPart.indexOf(']', bracket);`,
    `                if (close < 0) break;`,
    `                segments.add(dotPart.substring(bracket + 1, close));`,
    `                idx = close + 1;`,
    `            }`,
    `        }`,
    `        var out = new StringBuilder();`,
    `        for (var seg : segments) {`,
    mangledWireNames.length > 0 ? `            seg = WIRE_NAMES.getOrDefault(seg, seg);` : null,
    `            out.append('/').append(seg.replace("~", "~0").replace("/", "~1"));`,
    `        }`,
    `        return out.toString();`,
    `    }`,
    ``,
    // The last key of an RFC 6901 pointer, unescaped — the field a missing-field
    // message names (`/lines/0/qty` → `qty`).
    `    private static String lastKey(String pointer) {`,
    `        var seg = pointer.substring(pointer.lastIndexOf('/') + 1);`,
    `        return seg.replace("~1", "/").replace("~0", "~");`,
    `    }`,
    // M-T6.36: a `.ddd` member named after a Java reserved word is declared
    // with a mangled host identifier (`case` -> `case_`) plus `@JsonProperty`,
    // so Jackson and springdoc keep the wire spelling.  Spring's own binding
    // paths do NOT go through Jackson — a Bean Validation violation and an
    // `Errors.rejectValue(...)` both name the JAVA property — so the pointer
    // mapper is where the wire spelling is restored.  One entry per mangled
    // name in this project; absent entirely when there is none.
    mangledWireNames.length > 0
      ? [
          ``,
          `    private static final java.util.Map<String, String> WIRE_NAMES = java.util.Map.ofEntries(`,
          ...mangledWireNames.map(
            (n, i) =>
              `        java.util.Map.entry(${JSON.stringify(`${n}_`)}, ${JSON.stringify(n)})${i < mangledWireNames.length - 1 ? "," : ""}`,
          ),
          `    );`,
        ]
      : null,

    hasReferencedDelete && [
      ``,
      `    private static final java.util.Map<String, String> REFERENCED_DETAIL = java.util.Map.ofEntries(`,
      ...referencedSubjects.map(
        ([seg, name], i) =>
          `        java.util.Map.entry(${javaLit(seg)}, ${javaLit(wireSentenceFor("referenced-in-use", name))})${i < referencedSubjects.length - 1 ? "," : ""}`,
      ),
      `    );`,
      ``,
      `    /** The "<Aggregate> is still referenced" sentence of the aggregate the`,
      `     *  request path names. */`,
      `    private static String referencedDetail(WebRequest request) {`,
      `        if (request instanceof org.springframework.web.context.request.ServletWebRequest sw) {`,
      `            for (var seg : sw.getRequest().getRequestURI().split("/")) {`,
      `                var d = REFERENCED_DETAIL.get(seg);`,
      `                if (d != null) return d;`,
      `            }`,
      `        }`,
      `        return ${referencedFallback};`,
      `    }`,
      ``,
      `    /** Whether the request is an HTTP DELETE — the only request a`,
      `     *  still-referenced row can refuse. */`,
      `    private static boolean isDelete(WebRequest request) {`,
      `        return request instanceof org.springframework.web.context.request.ServletWebRequest sw`,
      `            && "DELETE".equals(sw.getRequest().getMethod());`,
      `    }`,
    ],
    // The SQLState reader is emitted only alongside the DataIntegrityViolation
    // handler that calls it, so a project with neither integrity arm stays
    // byte-identical.
    hasIntegrityHandler && [
      ``,
      `    /** First Postgres SQLState in a DataAccessException's cause chain, or null`,
      `     *  — 23001 = restrict_violation (still referenced), 23503 =
     *  foreign_key_violation (dangling reference), 23505 = unique. */`,
      `    private static String sqlState(Throwable e) {`,
      `        for (Throwable t = e; t != null; t = t.getCause()) {`,
      `            if (t instanceof java.sql.SQLException sql) return sql.getSQLState();`,
      `        }`,
      `        return null;`,
      `    }`,
    ],
    `}`,
    ``,
  );
}

/** The `queryMismatchMessage(Class)` helper: the ruled `type-mismatch`
 *  sentence of a query/path value that does not convert, picked by the Java
 *  type the parameter binds (`QUERY_PARAM_MISMATCH_MESSAGES`). */
function javaQueryMismatchMessageFn(): string[] {
  const kinds: readonly [QueryParamMismatchKind, readonly string[]][] = [
    ["integer", ["int.class", "Integer.class", "long.class", "Long.class"]],
    ["decimal", ["java.math.BigDecimal.class", "double.class", "Double.class"]],
    ["bool", ["boolean.class", "Boolean.class"]],
    [
      "datetime",
      [
        "java.time.OffsetDateTime.class",
        "java.time.Instant.class",
        "java.time.LocalDateTime.class",
      ],
    ],
    ["date", ["java.time.LocalDate.class"]],
  ];
  return [
    `    private static String queryMismatchMessage(Class<?> required) {`,
    ...kinds.map(
      ([kind, classes]) =>
        `        if (${classes.map((c) => `${c}.equals(required)`).join(" || ")}) return ${javaLit(QUERY_PARAM_MISMATCH_MESSAGES[kind])};`,
    ),
    `        return "Invalid value.";`,
    `    }`,
  ];
}
