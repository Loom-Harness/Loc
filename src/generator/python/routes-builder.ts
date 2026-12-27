import {
  destroyVersionCheck,
  operationVersionCheck,
  readsIfMatch,
} from "../../ir/enrich/version-check.js";
import { createInputFields } from "../../ir/enrich/wire-projection.js";
import type { CachedByIdRead } from "../../ir/plan/cache.js";
import {
  canOpLadder,
  createLadder,
  destroyLadder,
  findLadder,
  ladderGates,
  ladderPredicates,
  operationLadder,
  probeUndecided,
} from "../../ir/plan/gate-ladder.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import { answersIdOf } from "../../ir/plan/route-success.js";
import { rowScopeWriteGuard } from "../../ir/plan/row-scope.js";
import { hasSavePreconditions } from "../../ir/plan/save-preconditions.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
} from "../../ir/stdlib/generics.js";
import { variantTag } from "../../ir/stdlib/unions.js";
import type { PayloadIR } from "../../ir/types/loom-ir.js";
import {
  type BoundedContextIR,
  type EnrichedAggregateIR,
  type EnrichedBoundedContextIR,
  type EnrichedEntityPartIR,
  type ExprIR,
  exprUsesCurrentUser,
  type FindIR,
  findGateUsesCurrentUser,
  findUsesCurrentUser,
  type InvariantIR,
  type OperationIR,
  type ParamIR,
  type RepositoryIR,
  type TypeIR,
} from "../../ir/types/loom-ir.js";
import {
  type ApiOperationIR,
  apiStatusContext,
  derivedRouteTag,
  isAllFind,
  relativeOpPath,
  servedOperations,
} from "../../ir/util/api-surface.js";
import {
  canonicalCreate,
  canonicalDestroy,
  emitsRestCreate,
} from "../../ir/util/canonical-lifecycle.js";
import { commandAudited } from "../../ir/util/command-audited.js";
import { partsChildrenFirst } from "../../ir/util/containment-parent.js";
import { operationIdOf, operationNameOf } from "../../ir/util/declared-request.js";
import { disallowedDetail } from "../../ir/util/denial-detail.js";
import { deriveAggregateOperations } from "../../ir/util/derived-operations.js";
import { wireMaskable } from "../../ir/util/mask-of.js";
import { isMergePatchUpdate, mergePatchFields } from "../../ir/util/merge-patch.js";
import {
  lifecycleGatesReadRow,
  lifecycleGatesUseCurrentUser,
  maskWritePresenceParam,
  operationBodyUsesCurrentUser,
  operationGatesUseCurrentUser,
  type RequiresStmtIR,
} from "../../ir/util/op-gates.js";
import { errorStatuses, type OpErrorKind } from "../../ir/util/openapi-errors.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { listReadFind } from "../../ir/util/read-gates.js";
import { responseWireFor } from "../../ir/util/response-wire.js";
import { aggregateIsVersioned } from "../../ir/util/versioned-capability.js";
import {
  aggregateProblemParams,
  aggregateTypeKey,
  FIND_ABSENT_DETAIL,
  reasonPhrase,
  wireCode,
  wireSentenceFor,
  wireStatusResolver,
} from "../../ir/util/wire-policy.js";
import { type LinesPart, lines } from "../../util/code-builder.js";
import { pythonIdent, pythonWireIdent, pythonWireNeedsAlias, snake } from "../../util/naming.js";
import { ROW_VERSION_COLUMN } from "../../util/row-version.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { UUID_WIRE_PATTERN } from "../../util/uuid-wire.js";
import { isServerSourcedDefault, isValueObjectDefault } from "../_frontend/server-default.js";
import { PY_IMPORTS, pyRef } from "../_imports/python.js";
import { numericEncode } from "../_numeric/target.js";
import { findUnionSpec, type UnionMoneyKey, unionMoneyArms } from "../_payload/union-wire.js";
import {
  camelId,
  opCreate,
  opDestroy,
  opFind,
  opGetById,
  opList,
  SCHEMA_NAMES,
} from "../_symbols/plan.js";
import { renderPyCacheHit, renderPyCacheStore } from "./by-id-cache-builder.js";
import { pyCalendarDateWire, pyInstantWire } from "./codec-spelling.js";
import { pyCommandBodyParam } from "./command-body.js";
import {
  pyHistoryMapperName,
  pyHistoryReaderName,
  renderPyHistoryMapper,
} from "./emit/audit-history.js";
import { paramPyType, requestPyType, responsePyType, wireVoRef } from "./emit/http-models.js";
import {
  createFieldConstraints,
  createFieldMessageValidator,
  createModelValidator,
  withFieldConstraint,
} from "./emit/wire-constraints.js";
import { instanceVar } from "./instance-names.js";
import { authModule, PYM, vAgg, vRepo } from "./layout.js";
import { PY_NUMERIC } from "./numeric-codec.js";
import { type PyResponseUnion, pyResponsesKwarg } from "./openapi-responses-py.js";
import { PY, pyIdType, pyVoOrEnum } from "./py-symbols.js";
import { renderPyExpr, renderPyNegatedGuard } from "./render-expr.js";
import { emittableFinds } from "./repository-builder.js";
import { deleteGuardParams } from "./save-precondition.js";
import { hasStamp, type StampEvent, stampUsesUser } from "./stamp-call.js";
import { pyConflictRaise, pyErrorVariantReturn } from "./wire-policy-py.js";

// The symbols a routes module references, as `ref()` markers — the module's
// import block derives from the ones that survive into its text (M-T9.84).
// Exported where the sibling HTTP emitters (workflows, explicit handlers)
// spell the same FastAPI / pydantic / app names.
const fastapi = (n: string): string => pyRef("fastapi", n);
export const PY_HTTP = {
  APIRouter: fastapi("APIRouter"),
  Depends: fastapi("Depends"),
  Path: fastapi("Path"),
  Query: fastapi("Query"),
  Request: fastapi("Request"),
  Response: fastapi("Response"),
  JSONResponse: pyRef("fastapi.responses", "JSONResponse"),
  BaseModel: pyRef("pydantic", "BaseModel"),
  RootModel: pyRef("pydantic", "RootModel"),
  Annotated: pyRef("typing", "Annotated"),
  AsyncSession: pyRef("sqlalchemy.ext.asyncio", "AsyncSession"),
  JSON: pyRef("sqlalchemy", "JSON"),
  IntegrityError: pyRef("sqlalchemy.exc", "IntegrityError"),
  get_session: pyRef(PYM.dbEngine, "get_session"),
  iso: pyRef(PYM.dbWire, "iso"),
  make_dispatcher: pyRef(PYM.dispatch, "make_dispatcher"),
  NoopDomainEventDispatcher: pyRef(PYM.events, "NoopDomainEventDispatcher"),
  AggregateNotFoundError: pyRef(PYM.errors, "AggregateNotFoundError"),
  ConcurrencyError: pyRef(PYM.errors, "ConcurrencyError"),
  User: pyRef(authModule("user"), "User"),
  require_current_user: pyRef(authModule("user"), "require_current_user"),
  AuditEntryListResponse: pyRef(PYM.auditHistoryLog, "AuditEntryListResponse"),
  ProblemDetails: pyRef(PYM.httpProblem, "ProblemDetails"),
  problem: pyRef(PYM.httpProblem, "problem"),
  parse_if_match: pyRef(PYM.httpProblem, "parse_if_match"),
  record_domain_operation: pyRef(PYM.obsMetrics, "record_domain_operation"),
} as const;
const H = PY_HTTP;

/** `request: Request` — the FastAPI request parameter. */
export const PY_REQUEST_PARAM = `request: ${H.Request}`;
/** The principal bind off the request scope. */
export const PY_USER_BIND = `    current_user: ${H.User} = request.state.current_user`;
/** `SessionDep = Annotated[AsyncSession, Depends(get_session)]`. */
export const PY_SESSION_DEP = `SessionDep = ${H.Annotated}[${H.AsyncSession}, ${H.Depends}(${H.get_session})]`;

/** The aggregate's domain class (`from <context>.domain import <Agg>`). */
export function aggClassRef(name: string): string {
  return pyRef(vAgg(name), name);
}

/** The aggregate's repository class. */
export function repoClassRef(name: string): string {
  return pyRef(vRepo(name), `${name}Repository`);
}

// ---------------------------------------------------------------------------
// Routes emission — `<api>/<aggregates>.py`.  One APIRouter
// per aggregate with the canonical route set (parity with the Hono
// routes file):
//   POST   ""              → create (201, {id})           [hasCreate]
//   GET    ""              → all (200, list response)
//   GET    "/{id}"         → byId (200 / 404)
//   DELETE "/{id}"         → canonical destroy (204/404/409)
//   POST   "/{id}/<op>"    → public operation (204/400/404[/403])
//
// DTOs are Pydantic models named for OpenAPI parity
// (`<Agg>Response`, `Create<Agg>Request`, `<Op><Agg>Request`, …) with
// wire-cased (camelCase) attribute names — the DTO layer is
// wire-shaped; handlers coerce into the snake_case domain.
// operationIds use the shared token vocabulary (camelId — compared
// case-insensitively by the conformance gate).
//
// User-declared finds land in S8; returning ops / unions / paged in
// S12; currentUser threading in S16.
// ---------------------------------------------------------------------------

/** The response serializer call for one entity var — masked or plain.  A
 *  `mask unless` aggregate routes every RESPONSE boundary through
 *  `repo.to_wire_masked(x)` (which reads the ambient principal and redacts
 *  fail-closed); a mask-free aggregate keeps `repo.to_wire(x)` verbatim so
 *  non-mask projects stay byte-identical.  Internal (audit-snapshot) `to_wire`
 *  uses stay unmasked. */
function wireResp(agg: EnrichedAggregateIR, varExpr: string): string {
  return aggregateWireMasked(agg) ? `repo.to_wire_masked(${varExpr})` : `repo.to_wire(${varExpr})`;
}

export function buildPyRoutesFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  hasDispatch = false,
  /** Non-hosted id targets branded in <context>/contracts.py (M-T4.4).  Unused
   *  since the id imports derive from the `ref()` markers the id spellings
   *  write (M-T9.84) — kept so the orchestrator's call shape is unchanged. */
  _extraIdNames: readonly string[] = [],
  /** The aggregate's cached by-id read (`src/ir/plan/cache.ts`), when a cache
   *  resource on this deployable caches it. */
  cache?: CachedByIdRead,
): string {
  const slug = routeSegmentFor(agg.name);
  // THE UNIFICATION SEAM (api-surface.ts): route-set membership, decorator
  // paths, and the declared error statuses come from the shared derivation.
  // This file keeps what is genuinely python's: pydantic models, handler
  // bodies, the union-absent runtime translation, and the entity-history
  // route (`apiSurfaceCoverage.notLifted`).
  // `servedOperations`: a slot an explicit `route` claims is served by that
  // route's handler alone (D-EXPLICIT-ROUTE-WINS), so it is not routed here.
  const derivedOps = servedOperations(
    deriveAggregateOperations(agg, repo, apiStatusContext(ctx), ctx.payloads),
  );
  const createOp = derivedOps.find((o) => o.kind === "create");
  const allOp = derivedOps.find((o) => isAllFind(o));
  const getByIdOp = derivedOps.find((o) => o.kind === "getById");
  const destroyOp = derivedOps.find((o) => o.kind === "destroy");
  const opEntries = derivedOps.filter((o) => o.kind === "operation");
  const probeEntries = derivedOps.filter((o) => o.kind === "gateProbe");
  // Children-first so a nested part's `<Part>Response` is defined before the
  // `<Parent>Response` that references it (`list[LabelResponse]`) — no Pydantic
  // forward-ref.  Byte-identical when there is no part-in-part nesting.
  const parts: EnrichedEntityPartIR[] = partsChildrenFirst(agg.parts);
  // Extern ops (docs/extern.md, extern (b)) route exactly like any
  // other public operation: the aggregate's `<op>` method (preconditions → hook
  // → invariants) is a real method now, so `<aggregate>.<op>(…)` drives the whole
  // framework flow — no separate registry dispatch.
  const publicOps = agg.operations.filter((o) => o.visibility === "public");

  // One <Name>Paged response model per distinct paged carrier — the explicit
  // paged finds plus (M-T2.6) the implicit paged findAll (`all`, excluded from
  // emittableFinds but paged for a plain relational aggregate).
  const pagedNames = new Set<string>();
  const pagedModels: string[] = [];
  const autoAllFind = repo?.finds.find(
    (f) => f.name === "all" && f.params.length === 0 && !f.filter,
  );
  // A synthesized find (paged-run queryHandler support) is never auto-exposed
  // by the aggregate router — the queryHandler's own route is the exposure — so
  // it contributes no route and no `<Agg>Paged` DTO here.
  const exposedFinds = emittableFinds(repo).filter((f) => !f.synthesized);
  // Entity history (docs/audit.md) — the derived read over `audit_records`.
  // Read off the enrichment-derived `historyFind` rather than re-deriving
  // "is this audited" here, so the endpoint's gate + `ignoring` stance are the
  // ones enrichment resolved and cannot drift from the aggregate's list read.
  const historyFind = repo?.historyFind;
  const pagedCarriers = [...exposedFinds, ...(autoAllFind ? [autoAllFind] : [])];
  for (const f of pagedCarriers) {
    const paged = pagedReturn(f.returnType);
    if (!paged || pagedNames.has(paged.name)) continue;
    pagedNames.add(paged.name);
    pagedModels.push(
      lines(
        `class ${paged.name}(${H.BaseModel}):`,
        `    items: list[${agg.name}Response]`,
        "    page: int",
        "    pageSize: int",
        "    total: int",
        "    totalPages: int",
        "",
        "",
      ),
    );
  }
  const models = lines(
    ...parts.map((p) => responseModel(p.name, p, ctx)),
    responseModel(agg.name, agg, ctx),
    // Named array component for list endpoints (`<Agg>ListResponse`,
    // RootModel so FastAPI emits a $ref instead of an inline array) —
    // response-schema parity with the other backends.
    `class ${SCHEMA_NAMES.listResponse(agg.name)}(${H.RootModel}[list[${agg.name}Response]]):`,
    "    pass",
    "",
    "",
    // The `can_<op>` companion's response body — `{ allowed }` (one per
    // routes file when any operation has a probe).
    probeEntries.length > 0
      ? lines(`class CanResponse(${H.BaseModel}):`, "    allowed: bool", "", "")
      : null,
    ...pagedModels,
    hasCreateFactory(agg)
      ? createModels(agg, ctx)
      : answersIdOf(ctx, agg.name)
        ? createResponseModel(agg)
        : null,
    ...publicOps.map((op) => opRequestModel(agg, op, ctx)),
  );

  const routes = lines(
    `router = ${H.APIRouter}(prefix="/${slug}", tags=["${derivedRouteTag(agg)}"])`,
    "",
    "",
    `def _repo(session: ${H.AsyncSession}) -> ${repoClassRef(agg.name)}:`,
    hasDispatch
      ? `    return ${repoClassRef(agg.name)}(session, ${H.make_dispatcher}(session))`
      : `    return ${repoClassRef(agg.name)}(session, ${H.NoopDomainEventDispatcher}())`,
    createOp ? ["", "", createRoute(agg, ctx, createOp)] : null,
    allOp ? ["", "", allRoute(agg, repo, allOp)] : null,
    getByIdOp ? ["", "", byIdRoute(agg, getByIdOp, cache)] : null,
    // Entity history (docs/audit.md) — two path segments, so no collision with
    // the `/{id}` pattern above.  Driven by the enrichment-derived `historyFind`
    // so the read surface cannot disagree with the gate / `ignoring` stance
    // enrichment resolved.
    historyFind
      ? [
          "",
          "",
          renderPyHistoryMapper(ctx.payloads, agg),
          "",
          "",
          renderPyHistoryReader(agg),
          "",
          "",
          historyRoute(agg, historyFind, ctx),
        ]
      : null,
    destroyOp
      ? [
          "",
          "",
          destroyRoute(agg, conflictResolver(ctx), destroyOp, aggregateTypeKey(ctx.name, agg.name)),
        ]
      : null,
    ...opEntries.map((e) => ["", "", operationRoute(agg, e.operation!, ctx, e)]),
    // Can-query companions register after the operation routes (static
    // `can_<op>` paths, no collision with `/{id}`).
    ...probeEntries.map((e) => ["", "", canOpRoute(agg, e.operation!, e, getByIdOp?.find)]),
  );

  const body = `${models}\n\n\n${routes}`;

  return lines(
    `"""${agg.name} HTTP routes + wire DTOs.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "",
    PY_SESSION_DEP,
    "",
    "",
    body,
    "",
  );
}

/** `app.platform.http.problem` names this routes file references. */
/** The repo method a MUTATION route loads through: `get_by_id_for_write` when
 *  the aggregate carries a `writeScopeFilter` (authorization — the
 *  write scope is narrower than the read scope), else `get_by_id` (byte-
 *  identical).  Read routes always use `get_by_id`. */
function cmdLoad(agg: EnrichedAggregateIR): string {
  return rowScopeWriteGuard(agg) ? "get_by_id_for_write" : "get_by_id";
}

/** The per-route error-response matrix (openapi-errors.ts) as a
 *  FastAPI `responses=` kwarg (`pyResponsesKwarg`).  A route that declares
 *  its own 422 here also keeps FastAPI from adding its HTTPValidationError
 *  422.  `union` is the route's `T or E` result, whose split names the 200
 *  body and the error arms' problem bodies. */
export function errorResponsesKwarg(
  kind: OpErrorKind,
  guarded = false,
  extra: number[] = [],
  /** Structural-conflict status resolver (M-T3.4a) — threaded so the
   *  `destroy` FK-restrict declaration (`Referenced`) moves with the
   *  `httpStatus` override; omitted ⇒ literal 409 (byte-identical default). */
  resolve?: (name: string) => number,
  /** Body facts the `kind` cannot carry — `readsAggregate` for the workflow
   *  arm's conditional not-found rung.  See `errorStatuses`. */
  opts?: { readsAggregate?: boolean },
  union?: PyResponseUnion,
): string {
  const statuses = [...new Set([...errorStatuses(kind, guarded, resolve, opts), ...extra])].sort(
    (a, b) => a - b,
  );
  return pyResponsesKwarg(statuses, union);
}

/** The DERIVED operation's declared non-2xx set as the FastAPI `responses=`
 *  kwarg — `op.errorStatuses` is already httpStatus-resolved, sorted, and
 *  deduped (base table + when/versioned conflicts + union error arms), so the
 *  route renders it verbatim.  This is the unification seam: the numbers come
 *  from `deriveAggregateOperations`, only the kwarg idiom is python's. */
function derivedResponsesKwarg(op: ApiOperationIR, union?: PyResponseUnion): string {
  return pyResponsesKwarg(op.errorStatuses, union);
}

/** `resolveErrorStatus` bound to a context's `httpStatus` override map — the
 *  structural-conflict status resolver every route in the file threads
 *  (M-T3.4a). With no override every conflict resolves to 409 (byte-identical). */
function conflictResolver(ctx: EnrichedBoundedContextIR): (name: string) => number {
  return wireStatusResolver(ctx.structuralErrorStatuses);
}

/** The two pagination controls of a paged read, as FastAPI parameter
 *  declarations.  Both carry a DECLARED range: `ge=1` was already implied by
 *  the emitted repository, but nothing bounded the top, so an in-contract
 *  `page × pageSize` overflowed the SQL `OFFSET` and the read 500s
 *  (schemathesis F4).  `Query(...)` publishes `minimum`/`maximum` into the
 *  spec and turns an out-of-range value into FastAPI's standard 422 — the same
 *  bounds all five backends declare (`PAGED_MAX_PAGE` / `PAGED_MAX_PAGE_SIZE`). */
export const PY_PAGED_CONTROLS: readonly string[] = [
  `page: ${H.Annotated}[int, ${H.Query}(ge=1, le=${PAGED_MAX_PAGE})] = ${PAGED_DEFAULT_PAGE}`,
  `pageSize: ${H.Annotated}[int, ${H.Query}(ge=1, le=${PAGED_MAX_PAGE_SIZE})] = ${PAGED_DEFAULT_PAGE_SIZE}`,
];

/** The canonical dashed-hex uuid form.
 *
 *  Re-exported from `src/util/uuid-wire.ts`, which is now the ONE definition
 *  every backend and the frontend request schemas share.  This comment used to
 *  claim the shape was "the same shape `z.string().uuid()`, `Guid`-binding and
 *  `UUID.fromString` accept" — true of three of the four it named.  Hono's
 *  `.uuid()` additionally enforced RFC 4122's version/variant nibbles, so a
 *  placeholder id answered 422 there and 404 here; the constant was extracted
 *  to make the sentence true rather than aspirational. */
export const UUID_PATTERN = UUID_WIRE_PATTERN;

/** `{id}` path-param annotation carrying the uuid format every backend
 *  declares (paramTypeDiffs parity).  Shared with the workflow-instance
 *  byId route (workflows-builder.ts), whose correlation-id param must
 *  carry the same format.
 *
 *  `pattern=` ENFORCES what `format` only documented.  The param bound as a
 *  bare `str`, so a malformed `{id}` sailed past FastAPI into the repository
 *  and asyncpg refused the uuid comparison — a 500 where the published
 *  contract says 422 (`errorStatuses("getById")` declares it: "a path `{id}`
 *  is parsed as a uuid … and a failure answers the same 422 the body tier
 *  does").  A `pattern` miss raises `RequestValidationError`, which the
 *  emitted handler already renders as the 422 problem envelope.  Invisible to
 *  the paramTypeDiffs parity dimension, which compares `type` + `format`
 *  only — both unchanged.
 *
 *  Every identity — an aggregate's id, a workflow's correlation id — is a
 *  guid, so every `{id}` path param uses this one annotation. */
export const ID_PARAM = `id: ${H.Annotated}[str, ${H.Path}(pattern=r"${UUID_PATTERN}", json_schema_extra={"format": "uuid"})]`;

/** The domain error names this routes file actually references. */

/** Whether the REST layer exposes a create surface (POST route + request
 *  models) — an explicit / crud canonical `create` (or a creation event
 *  for an ES aggregate).  Symmetric with the DELETE gate; parity with Hono's
 *  `emitCreate`.  Distinct from the DOMAIN `create` factory, which stays on
 *  `isConstructible`. */
function hasCreateFactory(agg: EnrichedAggregateIR): boolean {
  return emitsRestCreate(agg);
}

// --- DTO models ---------------------------------------------------------------

function responseModel(
  name: string,
  ent: EnrichedAggregateIR | EnrichedEntityPartIR,
  ctx: EnrichedBoundedContextIR,
): string {
  // The rows of the declared response record (`responseWireFor`): a
  // provenanced field's lineage rides inside its own key as the
  // `Provenanced[T]` carrier, a containment is the part entity type.
  const fields = responseWireFor(ctx.payloads, ent);
  return lines(
    `class ${name}Response(${H.BaseModel}):`,
    fields.map((wf) => {
      const t =
        wf.source === "containment"
          ? containmentResponseType(wf.type)
          : responsePyType(wf.type, ctx);
      // A `mask unless` field can be redacted to null on a response (fail-closed),
      // so the wire schema must admit null even when the field is declared
      // non-optional (authorization.md §5).
      const optional = wf.optional || wf.type.kind === "optional" || wireMaskable(wf);
      const suffix =
        optional && !t.endsWith("| None") ? " | None = None" : optional ? " = None" : "";
      return withFieldConstraint(wf.name, `${t}${suffix}`, undefined);
    }),
    "",
    "",
  );
}

function containmentResponseType(t: TypeIR): string {
  if (t.kind === "array" && t.element.kind === "entity") return `list[${t.element.name}Response]`;
  if (t.kind === "entity") return `${t.name}Response | None`;
  return "object";
}

/** The Pydantic declaration of one aggregate create-request field: a
 *  non-nullable collection with no explicit default defaults to the empty list
 *  when omitted (the wire twin of the `array` arm of `hasImplicitDefault`; node
 *  emits `.default([])`).  Pydantic copies the default per instance. */
function createFieldDecl(
  f: ReturnType<typeof createInputFields>[number],
  ctx: EnrichedBoundedContextIR,
): string {
  const decl = requestFieldDecl(f.type, f.optional, ctx, f.default);
  const omittableList = f.type.kind === "array" && !f.optional && f.default === undefined;
  return omittableList ? `${decl} = []` : decl;
}

/** Map each create-input field to a Pydantic `Field(...)` expression carrying
 *  the constraints implied by the aggregate's single-field invariants, so an
 *  invalid create is rejected by FastAPI at the request boundary with 422
 *  (matching Hono's zod chains / Phoenix's changeset validations) instead of
 *  reaching the domain and raising DomainError → 400.  Mirrors the wire-scope
 *  + classifier filtering Hono uses (`takeSingleFieldChain`); `&&` conjuncts
 *  on one field (e.g. `email.matches(r) && email.length <= 120`) become a
 *  single `Field(pattern=, max_length=)`. */
function createModels(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): string {
  // Event-sourced create: the request shape is the create ACTION's
  // params (the command), not the field set (appliers A2.2).
  const esCreate = agg.persistedAs === "eventLog" ? agg.creates?.[0] : undefined;
  if (esCreate) {
    return lines(
      `class Create${agg.name}Request(${H.BaseModel}):`,
      esCreate.params.length > 0
        ? esCreate.params.map((p) =>
            withFieldConstraint(p.name, requestPyType(p.type, ctx), undefined),
          )
        : ["    pass"],
      "",
      "",
      createResponseModel(agg),
    );
  }
  const inputs = createInputFields(agg);
  const available = new Set(inputs.map((f) => f.name));
  const constraints = createFieldConstraints(agg.invariants, available);
  return lines(
    `class Create${agg.name}Request(${H.BaseModel}):`,
    inputs.length > 0
      ? inputs.map((f) =>
          withFieldConstraint(f.name, createFieldDecl(f, ctx), constraints.get(f.name)),
        )
      : ["    pass"],
    createFieldMessageValidator(agg.invariants, available),
    createModelValidator(agg.invariants, available, `Create${agg.name}Request`),
    "",
    "",
    createResponseModel(agg),
  );
}

/** The `{ id }` body of a route that answers an id of `agg`. */
function createResponseModel(agg: EnrichedAggregateIR): string {
  return lines(`class Create${agg.name}Response(${H.BaseModel}):`, "    id: str", "", "");
}

function opRequestModel(
  agg: EnrichedAggregateIR,
  op: OperationIR,
  ctx: EnrichedBoundedContextIR,
): string {
  // Field-level invariants (SYS-1): the op's request DTO gets the SAME wire
  // constraints as Create<Agg>Request, plus the op's own preconditions.
  // `available = op.params` drops any invariant over a field the op doesn't
  // take (mirrors the create-input filter), so an invalid update fails at the
  // FastAPI boundary (422) instead of reaching the domain floor.
  const cls = `${operationNameOf(ctx.payloads, agg, op.name)}Request`;
  const available = new Set(op.params.map((p) => p.name));
  const invariants: InvariantIR[] = [...agg.invariants, ...preconditionsAsInvariants(op)];
  const constraints = createFieldConstraints(invariants, available);
  // A merge-patch update (RS-47): every key is optional — an absent one keeps
  // the stored value, which the route reads off `model_fields_set`.
  const patch = mergePatchFields(op);
  return lines(
    `class ${cls}(${H.BaseModel}):`,
    op.params.length > 0
      ? op.params.map((p) =>
          withFieldConstraint(
            p.name,
            requestFieldDecl(p.type, patch !== null, ctx, undefined, "operation"),
            constraints.get(p.name),
          ),
        )
      : ["    pass"],
    createFieldMessageValidator(invariants, available),
    createModelValidator(invariants, available, cls, patch ?? undefined),
    "",
    "",
  );
}

/** Lift each `precondition` statement on an operation to an `InvariantIR` so the
 *  same wire classification (single-field `Field(...)` + cross-field
 *  `model_validator`) handles wire-translatable preconditions on `<Op>Request`,
 *  mirroring Hono's `preconditionsAsInvariants`. */
function preconditionsAsInvariants(op: OperationIR): InvariantIR[] {
  const out: InvariantIR[] = [];
  for (const s of op.statements) {
    if (s.kind === "precondition") out.push({ expr: s.expr, source: s.source, message: s.message });
  }
  return out;
}

/** Request-model field declaration with the cross-backend required-set
 *  semantics: a field with an EXPLICIT declared default becomes
 *  optional-with-that-default (matching Hono's `.default(<declared>)`);
 *  otherwise optional-typed values default to None, and a bare bool carries
 *  the language-defined implicit `= False`.
 *
 *  `defaultExpr` (the field's lowered `= <expr>` default) must win over the
 *  implicit bool `= False` — else `active: bool = true` omitted on create would
 *  arrive `False` (RS-6; surfaced by the python behavioral tier).
 *
 *  `slot` scopes the implicit bool rule to CREATE input, which is the only
 *  place it is defined (`hasImplicitDefault` in wire-projection.ts: "an omitted
 *  create input is well-defined without an explicit `= default`").  On an
 *  OPERATION body — `update` included — there is nothing to construct, so an
 *  omitted field is a missing required one, not a `False`: emitting `= False`
 *  there let a PUT that left out `active: bool = true` silently overwrite a
 *  stored `true` (RS-26, the inverse of RS-6). */
export function requestFieldDecl(
  t: TypeIR,
  optional: boolean,
  ctx: BoundedContextIR,
  defaultExpr?: ExprIR,
  slot: "create" | "operation" = "create",
): string {
  const base = requestPyType(t, ctx);
  // A SERVER-SOURCED default (`now()` / `currentUser.*`) must NOT be a Pydantic
  // field default: the expression is evaluated once at class definition (module
  // load), so `= datetime.now(UTC)` freezes every omitted row to boot time, and
  // `= current_user.tenant_id` is an outright import-time AttributeError (the
  // module-level `current_user` is the accessor function, not a request user).
  // Emit the field as optional (`| None = None`); the create handler coalesces
  // the per-request value.
  if (defaultExpr && isServerSourcedDefault(defaultExpr)) {
    return base.endsWith("| None") ? `${base} = None` : `${base} | None = None`;
  }
  // A VALUE-OBJECT default constructs the DOMAIN class, but this field is
  // typed as the WIRE model (`requestPyType` maps a VO to `<VO>Model`), so
  // `renderPyExpr` would put `Money(...)` in a `MoneyModel` slot — a
  // `mypy --strict` incompatible-assignment.  Re-render it in the wire shape.
  // Pydantic evaluates a field default per model instantiation, so unlike the
  // server-sourced case there is nothing frozen at import and no coalesce
  // needed — the default can simply BE the wire value.
  if (defaultExpr && isValueObjectDefault(defaultExpr) && defaultExpr.kind === "call") {
    const args = defaultExpr.args
      .map((a, i) => {
        const slot = defaultExpr.argNames?.[i];
        return `${slot ? `${slot}=` : ""}${renderPyExpr(a)}`;
      })
      .join(", ");
    return `${base} = ${wireVoRef(defaultExpr.name, `${defaultExpr.name}Model`)}(${args})`;
  }
  if (defaultExpr) return `${base} = ${renderPyExpr(defaultExpr)}`;
  const isOpt = optional || t.kind === "optional";
  if (isOpt) return base.endsWith("| None") ? `${base} = None` : `${base} | None = None`;
  if (slot === "create" && t.kind === "primitive" && t.name === "bool") return `${base} = False`;
  return base;
}

// --- wire → domain coercion -----------------------------------------------------

/** Coerce one validated request value into the domain argument shape:
 *  brand ids, construct VOs positionally, pass parsed scalars through. */
export function pyWireToDomain(expr: string, t: TypeIR, ctx: BoundedContextIR): string {
  switch (t.kind) {
    case "id":
      return `${pyIdType(t.targetName)}(${expr})`;
    case "valueobject": {
      const vo = findValueObjectInScope(ctx, t.name);
      if (!vo) return expr;
      const args = vo.fields
        .map((vf) => pyWireToDomain(`${expr}.${pythonWireIdent(vf.name)}`, vf.type, ctx))
        .join(", ");
      return `${pyVoOrEnum(t.name)}(${args})`;
    }
    case "array": {
      const inner = pyWireToDomain("__item", t.element, ctx);
      return inner === "__item" ? `list(${expr})` : `[${inner} for __item in ${expr}]`;
    }
    case "optional": {
      const inner = pyWireToDomain(expr, t.inner, ctx);
      return inner === expr ? expr : `(${inner} if ${expr} is not None else None)`;
    }
    case "primitive":
      // Money arrives as its canonical decimal string (`requestPyType` →
      // `str`, wire parity with Hono/.NET); the domain works in Decimal.
      if (t.name === "money") return `${PY.Decimal}(${expr})`;
      // Sub-millisecond input is TRUNCATED at ingress (RS-38): pydantic keeps
      // the microseconds a request carried, so without this the stored value
      // (µs) and the wire value (ms, `iso`) disagree and a read-back no longer
      // equals the write.  Truncation, never rounding — rounding `.9996` would
      // carry the instant into the next second.  Inline (no helper import) so
      // every module that rides this conversion stays self-contained.
      if (t.name === "datetime")
        return `${expr}.replace(microsecond=${expr}.microsecond // 1000 * 1000)`;
      return expr;
    case "entity": {
      // A declared record PAYLOAD — the workflow explicit-command param
      // (`create(c: FileClaim)`, #2864 D7/T2).  Its wire model and its domain
      // dataclass are two distinct types, so the value is rebuilt field by
      // field exactly as a value object is: without it `Claim.create(
      // cargo=c.cargo, …)` passed a `str` where the factory declares a
      // `CargoId`.  Every other `entity` is a containment part, which keeps
      // the pass-through the default arm gives.
      const pl = ctx.payloads.find((x) => x.name === t.name && !x.variants);
      if (!pl) return expr;
      const args = pl.fields
        .map((pf) => pyWireToDomain(`${expr}.${pythonWireIdent(pf.name)}`, pf.type, ctx))
        .join(", ");
      return `${t.name}(${args})`;
    }
    default:
      return expr;
  }
}

// --- lifecycle stamps -----------------------------------------------------------

/** The `<var>._stamp_on_<event>([current_user])` call line — emitted right
 *  before the repository persist (parity with Java's service stamp call).
 *  The in-process save sites use `pyStampedSaveLines` (`stamp-call.ts`). */
function stampCall(agg: EnrichedAggregateIR, event: StampEvent, varName: string): string {
  return `    ${varName}._stamp_on_${event}(${stampUsesUser(agg, event) ? "current_user" : ""})`;
}

// --- routes ---------------------------------------------------------------------

/** The request-body parameter of an operation route: an operation that takes
 *  a parameter reads a JSON body (optional while every parameter is), and one
 *  that takes none reads no body, so it answers any request whatever its
 *  content type. */
function opBodyParam(
  agg: EnrichedAggregateIR,
  op: OperationIR,
  payloads: readonly PayloadIR[],
): string[] {
  return op.params.length > 0
    ? [pyCommandBodyParam(`${operationNameOf(payloads, agg, op.name)}Request`, op.params)]
    : [];
}

// The lifecycle audit row for a `create(...) audited` — staged through the repo
// (same session, so it commits with the save).  Asymmetry: `before` is JSON null
// (JSON.NULL → the `null` literal, satisfying the NOT NULL jsonb column),
// `after` is the freshly-created wire snapshot keyed by the generated id.
function createAuditCall(agg: EnrichedAggregateIR): string[] {
  return [
    "    await repo.record_audit(",
    `        operation_id=${JSON.stringify(camelId(opCreate(agg.name)))},`,
    '        action="create",',
    `        target_type=${JSON.stringify(agg.name)},`,
    `        target_id=str(${instanceVar(agg)}.id),`,
    `        before=${H.JSON}.NULL,`,
    `        after=repo.to_wire(${instanceVar(agg)}),`,
    "    )",
  ];
}

function createRoute(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  apiOp: ApiOperationIR,
): string {
  const createAction = agg.persistedAs === "eventLog" ? agg.creates?.[0] : canonicalCreate(agg);
  const auditCreate = commandAudited(createAction);
  const esCreate = agg.persistedAs === "eventLog" ? agg.creates?.[0] : undefined;
  if (esCreate) {
    const args = esCreate.params
      .map(
        (p) =>
          `${pythonIdent(p.name)}=${pyWireToDomain(`body.${pythonWireIdent(p.name)}`, p.type, ctx)}`,
      )
      .join(", ");
    return lines(
      `@router.post("${relativeOpPath(apiOp)}", status_code=201, response_model=Create${agg.name}Response, operation_id="${camelId(apiOp.idTokens)}"${derivedResponsesKwarg(apiOp)})`,
      `async def create_${snake(agg.name)}(${pyCommandBodyParam(`Create${agg.name}Request`, createInputFields(agg))}, session: SessionDep) -> dict[str, object]:`,
      `    ${instanceVar(agg)} = ${aggClassRef(agg.name)}.create(${args})`,
      auditCreate ? "    repo = _repo(session)" : null,
      auditCreate
        ? `    await repo.save(${instanceVar(agg)})`
        : `    await _repo(session).save(${instanceVar(agg)})`,
      ...(auditCreate ? createAuditCall(agg) : []),
      `    ${PY.log}("info", "aggregate_created", aggregate=${JSON.stringify(agg.name)}, id=${instanceVar(agg)}.id)`,
      `    ${H.record_domain_operation}(${JSON.stringify(agg.name)}, "create")`,
      `    return {"id": ${instanceVar(agg)}.id}`,
    );
  }
  const inputs = createInputFields(agg);
  // A server-sourced field default (`now()` / `currentUser.*`) is applied
  // per-request HERE (the request field is optional): the factory arg coalesces
  // the client's value with the freshly-evaluated default.  In the handler body
  // `renderPyExpr` yields `datetime.now(UTC)` / `current_user.<claim>` off the
  // request-scoped local — authoritative server-side, not frozen at import.
  const args = inputs
    .map((f) => {
      const wire = pyWireToDomain(`body.${pythonWireIdent(f.name)}`, f.type, ctx);
      if (f.default !== undefined && isServerSourcedDefault(f.default)) {
        return `${pythonIdent(f.name)}=${wire} if body.${pythonWireIdent(f.name)} is not None else ${renderPyExpr(f.default)}`;
      }
      return `${pythonIdent(f.name)}=${wire}`;
    })
    .join(", ");
  // Lifecycle stamps (audit / softDelete): apply onCreate stamps right before
  // the persist.  A principal-referencing stamp threads `current_user` off the
  // request scope (the route then takes a `request: Request` param).  A
  // `currentUser.*` field default needs the same binding.
  const defaultUsesPrincipal = inputs.some(
    (f) =>
      f.default !== undefined &&
      isServerSourcedDefault(f.default) &&
      !(f.default.kind === "literal" && f.default.lit === "now"),
  );
  const stampUsesPrincipal = stampUsesUser(agg, "create") || defaultUsesPrincipal;
  // The canonical create's `requires` gate needs the same request-scoped
  // principal the stamps and `currentUser.*` defaults do — one binding serves
  // all three (a second `current_user: User = …` would be a redefinition ruff
  // flags).
  const gateUsesPrincipal = lifecycleGatesUseCurrentUser(canonicalCreate(agg));
  const bindPrincipal = stampUsesPrincipal || gateUsesPrincipal;
  const sig = [
    pyCommandBodyParam(`Create${agg.name}Request`, createInputFields(agg)),
    ...(bindPrincipal ? [PY_REQUEST_PARAM] : []),
    "session: SessionDep",
  ].join(", ");
  return lines(
    `@router.post("${relativeOpPath(apiOp)}", status_code=201, response_model=Create${agg.name}Response, operation_id="${camelId(apiOp.idTokens)}"${derivedResponsesKwarg(apiOp)})`,
    `async def create_${snake(agg.name)}(${sig}) -> dict[str, object]:`,
    bindPrincipal ? PY_USER_BIND : null,
    // BEFORE the factory: a denied create must construct nothing (and, when
    // audited, stage nothing).
    ...lifecycleGate(canonicalCreate(agg), undefined, (name) => {
      const f = inputs.find((q) => q.name === name);
      return f ? pyWireToDomain(`body.${pythonWireIdent(f.name)}`, f.type, ctx) : undefined;
    }),
    `    ${instanceVar(agg)} = ${aggClassRef(agg.name)}.create(${args})`,
    hasStamp(agg, "create") ? stampCall(agg, "create", instanceVar(agg)) : null,
    auditCreate ? "    repo = _repo(session)" : null,
    auditCreate
      ? `    await repo.save(${instanceVar(agg)})`
      : `    await _repo(session).save(${instanceVar(agg)})`,
    ...(auditCreate ? createAuditCall(agg) : []),
    `    ${PY.log}("info", "aggregate_created", aggregate=${JSON.stringify(agg.name)}, id=${instanceVar(agg)}.id)`,
    `    ${H.record_domain_operation}(${JSON.stringify(agg.name)}, "create")`,
    `    return {"id": ${instanceVar(agg)}.id}`,
  );
}

function allRoute(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  apiOp: ApiOperationIR,
): string {
  // The implicit findAll is paged (M-T2.6) for a plain relational aggregate: the
  // list GET carries the `<Agg>Paged` envelope + page/pageSize/sort/dir query
  // controls and maps the `PagedResult` carrier to the wire shape — matching
  // every other backend.  A non-paged findAll keeps the bare-array list.
  const autoAll = repo?.finds.find((f) => f.name === "all" && f.params.length === 0 && !f.filter);
  const paged = autoAll ? pagedReturn(autoAll.returnType) : null;
  // The LIST read's authorization gate.  The list endpoint is emitted here
  // rather than in the named-find loop (`emittableFinds` filters `all` out — it
  // has a bespoke paged shape), which is exactly how its `requires` came to be
  // dropped while every named find's was honoured.  Same 403-before-query
  // contract as `findRoute` below, down to the message and the negated-guard
  // rendering (`x not in y`, ruff E713).
  const listRead = listReadFind(repo);
  const [gate] = ladderPredicates(findLadder(listRead));
  const gateUsesUser = !!gate && exprUsesCurrentUser(gate);
  const userParam = gateUsesUser ? [PY_REQUEST_PARAM] : [];
  const gateLines: LinesPart = gate
    ? [
        gateUsesUser ? PY_USER_BIND : null,
        `    if ${renderPyNegatedGuard(gate)}:`,
        `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: find ${listRead!.name}`)})`,
      ]
    : null;
  if (paged) {
    // `request` (when the gate needs it) precedes the defaulted params — Python
    // forbids a non-default parameter after a defaulted one.
    const sig = [
      ...userParam,
      "session: SessionDep",
      ...PY_PAGED_CONTROLS,
      `sort: str = "id"`,
      `dir: str = "asc"`,
    ].join(", ");
    return lines(
      `@router.get("${relativeOpPath(apiOp)}", response_model=${paged.name}, operation_id="${camelId(opList(agg.name))}"${derivedResponsesKwarg(apiOp)})`,
      `async def all_${routeSegmentFor(agg.name)}(${sig}) -> dict[str, object]:`,
      gateLines,
      "    repo = _repo(session)",
      "    result = await repo.all(page, pageSize, sort, dir)",
      "    return {",
      `        "items": [${wireResp(agg, instanceVar(agg))} for ${instanceVar(agg)} in result.items],`,
      '        "page": result.page,',
      '        "pageSize": result.page_size,',
      '        "total": result.total,',
      '        "totalPages": result.total_pages,',
      "    }",
    );
  }
  return lines(
    `@router.get("${relativeOpPath(apiOp)}", response_model=${SCHEMA_NAMES.listResponse(agg.name)}, operation_id="${camelId(opList(agg.name))}"${derivedResponsesKwarg(apiOp)})`,
    `async def all_${routeSegmentFor(agg.name)}(${[...userParam, "session: SessionDep"].join(", ")}) -> list[dict[str, object]]:`,
    gateLines,
    "    repo = _repo(session)",
    `    return [${wireResp(agg, "root")} for root in await repo.all()]`,
  );
}

function byIdRoute(
  agg: EnrichedAggregateIR,
  apiOp: ApiOperationIR,
  cache: CachedByIdRead | undefined,
): string {
  // The aggregate's read gate (`policy { read T requires <expr> }`) gates this
  // read, BEFORE the load (403 for an existing and a missing id alike).  The
  // same gate sits on the list read `all`, so its `User` / `ForbiddenError`
  // imports are already in.
  const byIdFind = apiOp.find;
  const gate = ladderPredicates(findLadder(byIdFind))[0];
  const gateUsesUser = !!gate && exprUsesCurrentUser(gate);
  return lines(
    `@router.get("${relativeOpPath(apiOp)}", response_model=${agg.name}Response, operation_id="${camelId(opGetById(agg.name))}"${derivedResponsesKwarg(apiOp)})`,
    `async def get_${snake(agg.name)}_by_id(${ID_PARAM}, ${gateUsesUser ? "request: Request, " : ""}session: SessionDep) -> ${cache ? H.Response : "dict[str, object]"}:`,
    gateUsesUser ? "    current_user: User = request.state.current_user" : null,
    gate ? `    if ${renderPyNegatedGuard(gate)}:` : null,
    gate
      ? `        raise ForbiddenError(${JSON.stringify(`Forbidden: find ${byIdFind!.name}`)})`
      : null,
    // The cache key is the canonical (lower-case) id the repository's writes evict by.
    cache ? renderPyCacheHit(cache, "id.lower()") : null,
    "    repo = _repo(session)",
    cache
      ? renderPyCacheStore(
          cache,
          "id.lower()",
          wireResp(agg, `await repo.get_by_id(${pyIdType(agg.name)}(id))`),
          `${agg.name}Response`,
        )
      : `    return ${wireResp(agg, `await repo.get_by_id(${pyIdType(agg.name)}(id))`)}`,
  );
}

/** The `app.platform.auth.user` accessor import the history path needs, or `null`.
 *
 *  Two readers, two accessors (see the call site): the mapper's mask blocks
 *  take the non-raising `current_user`, the route's `requires` gate takes the
 *  fail-closed `require_current_user`.  A gated AND masked history imports
 *  both; neither reader present imports nothing (ruff F401). */

/** `GET /{id}/history` — the per-entity audit trail (docs/audit.md).
 *
 *  Three guards, in order, mirroring the Hono port exactly:
 *    1. the inherited `requires` gate → 403 before any query runs;
 *    2. ENTITY reachability via `get_by_id`, which already carries every
 *       capability query-filter (the `tenantOwned` tenant floor included) —
 *       `audit_records` has no tenant column of its own to scope, so a row the
 *       caller cannot read 404s here rather than yielding a readable timeline;
 *    3. the per-caller mask, applied inside the mapper.
 */
function historyRoute(
  agg: EnrichedAggregateIR,
  find: FindIR,
  ctx: EnrichedBoundedContextIR,
): string {
  const gateUsesUser = findGateUsesCurrentUser(find);
  return lines(
    `@router.get("/{id}/history", response_model=${H.AuditEntryListResponse}, operation_id="${camelId(opFind(agg.name, "history"))}"${errorResponsesKwarg("getById", false, [], conflictResolver(ctx))})`,
    `async def history_${snake(agg.name)}(${ID_PARAM}, session: SessionDep) -> list[dict[str, object]]:`,
    "    repo = _repo(session)",
    // The FAIL-CLOSED accessor: the gate dereferences a claim on the
    // principal, so "no principal" must reject, not `AttributeError` on
    // `None` (which the non-raising getter would hand it — also
    // `mypy --strict` union-attr red).  Same seam the always-on principal
    // capability filters use.  The mask blocks in the mapper keep the
    // non-raising getter: there, absence means "drop the entry".
    gateUsesUser ? `    current_user_ = ${H.require_current_user}()` : null,
    ladderPredicates(findLadder(find))[0]
      ? `    if ${renderPyNegatedGuard(ladderPredicates(findLadder(find))[0], { thisName: "self", currentUserExpr: "current_user_" })}:\n        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: find ${find.name}`)})`
      : null,
    // (2) and (3) — the shared reader.
    `    return await ${pyHistoryReaderName(agg)}(repo, ${pyIdType(agg.name)}(id))`,
  );
}

/** The module-scope history reader the route and a `queryHandler`'s
 *  `let h = Repo.history(id)` both call, so the trail has one implementation
 *  per aggregate: reachability through `get_by_id` (it carries every capability
 *  query-filter, the `tenantOwned` floor included, and raises the 404 for an
 *  absent or out-of-scope row — `audit_records` has no tenant column of its own
 *  to scope), then the trail mapped through the per-caller mask.  The read
 *  gate is the caller's, ahead of this call. */
function renderPyHistoryReader(agg: EnrichedAggregateIR): string {
  return lines(
    `async def ${pyHistoryReaderName(agg)}(repo: ${repoClassRef(agg.name)}, id: ${pyIdType(agg.name)}) -> list[dict[str, object]]:`,
    `    await repo.get_by_id(id)`,
    `    __rows = await repo.history(id)`,
    `    return [${pyHistoryMapperName(agg)}(__row) for __row in __rows]`,
  );
}

function destroyRoute(
  agg: EnrichedAggregateIR,
  resolve: (name: string) => number,
  apiOp: ApiOperationIR,
  typeKey: string,
): string {
  // The cross-aggregate `X id` FK is ON DELETE RESTRICT — a still-referenced
  // delete raises IntegrityError → the `Referenced` structural conflict,
  // remappable via `httpStatus` (M-T3.4a). Default resolves to 409.
  const referencedInUse = resolve("Referenced");
  // Audited destroy: snapshot the loaded wire shape, stage the audit row through
  // the repo (same session → commits with the delete), THEN hard-delete.
  // Asymmetry: `before` is the last snapshot, `after` is JSON null (JSON.NULL →
  // the `null` literal, satisfying the NOT NULL jsonb column).
  const auditDestroy = commandAudited(canonicalDestroy(agg));
  const destroyAuditCall = auditDestroy
    ? [
        "    await repo.record_audit(",
        `        operation_id=${JSON.stringify(camelId(opDestroy(agg.name)))},`,
        '        action="destroy",',
        `        target_type=${JSON.stringify(agg.name)},`,
        "        target_id=str(id),",
        "        before=__before,",
        `        after=${H.JSON}.NULL,`,
        "    )",
      ]
    : [];
  // The canonical destroy's `requires` gates run in ladder order
  // (`destroyLadder`): one that reads no row before the load, one that reads
  // the row after it, and all of them BEFORE the audit row is staged, so a
  // denied delete records nothing.  A principal-only gate reads no field, so it
  // needs no receiver — the load still runs as the 404 probe but is not bound
  // (ruff F841).
  const destroyGateReadsRow = lifecycleGatesReadRow(canonicalDestroy(agg));
  const destroyGateUsesUser = lifecycleGatesUseCurrentUser(canonicalDestroy(agg));
  // A `versioned` row's DELETE reads `If-Match` like a named operation
  // (`destroyVersionCheck`): a stale tag raises the ConcurrencyError a stale
  // save raises (409); with no usable tag the loaded version stands.
  // A save-time precondition's token is compared by the guarded delete itself,
  // which the route hands the loaded aggregate and the client's tag.
  const destroyCheck = destroyVersionCheck(agg);
  const destroyIfMatch =
    readsIfMatch(destroyCheck) &&
    !(destroyCheck.checksVersion !== "none" && destroyCheck.guard === "save-precondition");
  const deleteGuard = deleteGuardParams(agg);
  const bindLoaded = auditDestroy || destroyGateReadsRow || destroyIfMatch || deleteGuard.loaded;
  return lines(
    `@router.delete("${relativeOpPath(apiOp)}", status_code=204, operation_id="${camelId(opDestroy(agg.name))}"${derivedResponsesKwarg(apiOp)})`,
    `async def destroy_${snake(agg.name)}(${ID_PARAM}, ${PY_REQUEST_PARAM}, session: SessionDep) -> ${H.Response}:`,
    "    repo = _repo(session)",
    destroyGateUsesUser ? PY_USER_BIND : null,
    ...destroyLadder(canonicalDestroy(agg), { readsIfMatch: false }).flatMap((step) =>
      step.step === "requires"
        ? lifecycleGateStmt(step.gate)
        : step.step === "row-requires"
          ? lifecycleGateStmt(step.gate, instanceVar(agg))
          : step.step === "load"
            ? [
                bindLoaded
                  ? `    ${instanceVar(agg)} = await repo.${cmdLoad(agg)}(${pyIdType(agg.name)}(id))`
                  : `    await repo.${cmdLoad(agg)}(${pyIdType(agg.name)}(id))`,
              ]
            : [],
    ),
    ...(destroyIfMatch
      ? [
          // `chr(34)` is a literal double-quote (see `versionedSave`).
          '    __if_match = request.headers.get("if-match", "").strip(chr(34))',
          `    if __if_match.isdigit() and int(__if_match) != ${instanceVar(agg)}.${ROW_VERSION_COLUMN}:`,
          `        ${pyConflictRaise(H.ConcurrencyError, agg.name, "id")}`,
        ]
      : []),
    auditDestroy ? `    __before = repo.to_wire(${instanceVar(agg)})` : null,
    ...destroyAuditCall,
    deleteGuard.expected ? `    __expected = ${H.parse_if_match}(request)` : null,
    "    try:",
    `        await repo.delete(${pyIdType(agg.name)}(id)${deleteGuard.loaded ? `, loaded=${instanceVar(agg)}` : ""}${deleteGuard.expected ? ", expected_version=__expected" : ""})`,
    `    except ${H.IntegrityError}:`,
    "        await session.rollback()",
    `        return ${H.problem}(`,
    "            request,",
    `            ${referencedInUse},`,
    `            ${JSON.stringify(reasonPhrase(referencedInUse))},`,
    `            ${JSON.stringify(wireSentenceFor("referenced-in-use", agg.name))},`,
    `            code=${JSON.stringify(wireCode("referenced-in-use"))},`,
    `            params=${JSON.stringify(aggregateProblemParams("referenced-in-use", typeKey))},`,
    "        )",
    `    return ${H.Response}(status_code=204)`,
  );
}

/** The value an operation handler passes for parameter `p`: the wire value,
 *  or, on a merge-patch update (RS-47), the stored value when the body left the
 *  key out.  A required field's `None` can only mean absent (the model refused
 *  an explicit null); an optional one asks `model_fields_set`. */
function opArgExpr(
  agg: EnrichedAggregateIR,
  op: OperationIR,
  p: ParamIR,
  ctx: BoundedContextIR,
): string {
  const attr = `body.${pythonWireIdent(p.name)}`;
  const value = pyWireToDomain(attr, p.type, ctx);
  if (!isMergePatchUpdate(op)) return value;
  const present =
    p.type.kind === "optional"
      ? `${JSON.stringify(pythonWireIdent(p.name))} in body.model_fields_set`
      : `${attr} is not None`;
  return `(${value} if ${present} else ${instanceVar(agg)}.${pythonIdent(p.name)})`;
}

/** The hoisted authorization gate — the leading run of `requires` statements,
 *  evaluated by the HANDLER rather than the aggregate (`src/ir/util/op-gates.ts`).
 *
 *  Emitted post-load (so a row-aware term reads the loaded aggregate) and BEFORE
 *  the `when` state gate: 403 precedes 409, so an unauthorized caller never
 *  learns the row's state. */
function requiresGate(
  agg: EnrichedAggregateIR,
  op: OperationIR,
  ctx: BoundedContextIR,
  which: "row-free" | "row-reading" = "row-reading",
): string[] {
  // The gate ladder (`ir/plan/gate-ladder.ts`): a gate that reads no row runs
  // before the load, one that reads the row after it.
  return ladderGates(
    operationLadder(op, { readsIfMatch: false }),
    which === "row-reading" ? "row-requires" : "requires",
  ).flatMap((g) => {
    // `renderPyNegatedGuard` (not a bare `not (...)`) so a membership gate keeps
    // the idiomatic `x not in y` the statement renderer produced before the
    // hoist — the check moved, its spelling shouldn't.
    const guard = renderPyNegatedGuard(g.expr, {
      thisName: instanceVar(agg),
      // Operation params are NOT locals here — the handler holds them at the
      // wire-read expression the call is about to pass (on a merge-patch
      // update, the merged value — `opArgExpr`).
      paramExpr: (name) => {
        const p = op.params.find((q) => q.name === name);
        return p ? opArgExpr(agg, op, p, ctx) : undefined;
      },
    });
    // A merge-patch update's mask write gate runs only when the body carries
    // the masked key (an absent key keeps the stored value).
    const present = maskWritePresenceParam(op, g);
    return [
      present
        ? `    if ${JSON.stringify(pythonWireIdent(present))} in body.model_fields_set and ${guard}:`
        : `    if ${guard}:`,
      `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: ${g.source}`)})`,
    ];
  });
}

/** The canonical `create` / `destroy` authorization gate, in the ROUTE.
 *
 *  The same statements, the same `renderPyNegatedGuard` spelling and the same
 *  `ForbiddenError` (→ 403) as `requiresGate` above — the lifecycle gate is the
 *  operation gate with a different receiver:
 *
 *    create  — none.  It runs BEFORE the factory, so it reads the principal
 *              only (`loom.lifecycle-guard-unreadable` enforces that).
 *    destroy — the loaded aggregate for a gate that reads the row, after the load; a
 *              gate that reads no row runs before it (`destroyLadder`). */
function lifecycleGate(
  action: OperationIR | null | undefined,
  thisName?: string,
  paramExpr?: (name: string) => string | undefined,
): string[] {
  // A create gate's parameters are the create-input fields the body carries
  // (`loom.lifecycle-guard-unreadable` admits no other).
  return ladderGates(createLadder(action), "requires").flatMap((g) =>
    lifecycleGateStmt(g, thisName, paramExpr),
  );
}

/** One lifecycle gate's refusal. */
function lifecycleGateStmt(
  g: RequiresStmtIR,
  thisName?: string,
  paramExpr?: (name: string) => string | undefined,
): string[] {
  return [
    `    if ${renderPyNegatedGuard(g.expr, { thisName: thisName ?? "self", ...(paramExpr ? { paramExpr } : {}) })}:`,
    `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: ${g.source}`)})`,
  ];
}

/** The `when` state-gate line(s) injected after the aggregate loads and
 *  before the operation body runs — false → DisallowedError (409),
 *  matching the side-effect-free `can_<op>` predicate. */
function whenGate(agg: EnrichedAggregateIR, op: OperationIR): string[] {
  if (!op.when) return [];
  return [
    `    if ${renderPyNegatedGuard(op.when, { thisName: instanceVar(agg) })}:`,
    `        raise ${PY.DisallowedError}(${JSON.stringify(disallowedDetail(op.name, agg.name))})`,
  ];
}

/** The auto-exposed, side-effect-free `GET /{id}/can_<op>` companion of a
 *  `when`-gated operation — returns `{ allowed }` so a UI can enable/disable
 *  the action without invoking it (the canCommand pattern).
 *
 *  It runs the operation's gate ladder (`ir/plan/gate-ladder.ts`) without a
 *  body: the by-id read's gate refuses (403) and a row outside the read scope
 *  is 404, exactly as `GET /{id}` answers, so the probe tells a caller nothing
 *  the read would not; the operation's own `requires` and `when` fold into
 *  `allowed`. */
function canOpRoute(
  agg: EnrichedAggregateIR,
  op: OperationIR,
  apiOp: ApiOperationIR,
  readFind: FindIR | undefined,
): string {
  const pred = renderPyExpr(op.when as ExprIR, { thisName: instanceVar(agg) });
  const readGate = ladderPredicates(findLadder(readFind))[0];
  // The probe's ladder (`canOpLadder`): a gate that reads an operation
  // parameter cannot be decided without a body, so the probe answers `False`
  // for it, after the load so a missing row is still 404.
  const ladder = canOpLadder(op);
  const undecidable = probeUndecided(ladder);
  const gateLines = (rowReading: boolean): string[] =>
    ladderGates(ladder, rowReading ? "row-requires" : "requires").flatMap((g) => [
      `    if ${renderPyNegatedGuard(g.expr, { thisName: instanceVar(agg) })}:`,
      '        return {"allowed": False}',
    ]);
  const bindsFound = !undecidable || ladderGates(ladder, "row-requires").length > 0;
  const needsUser =
    (readGate !== undefined && exprUsesCurrentUser(readGate)) || operationGatesUseCurrentUser(op);
  return lines(
    `@router.get("${relativeOpPath(apiOp)}", response_model=CanResponse, operation_id="${camelId(apiOp.idTokens)}"${derivedResponsesKwarg(apiOp)})`,
    `async def can_${snake(op.name)}_${snake(agg.name)}(${ID_PARAM}, ${needsUser ? "request: Request, " : ""}session: SessionDep) -> dict[str, object]:`,
    needsUser ? PY_USER_BIND : null,
    readGate ? `    if ${renderPyNegatedGuard(readGate)}:` : null,
    readGate
      ? `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: find ${readFind!.name}`)})`
      : null,
    ...gateLines(false),
    "    repo = _repo(session)",
    `    ${bindsFound ? `${instanceVar(agg)} = ` : ""}await repo.get_by_id(${pyIdType(agg.name)}(id))`,
    ...gateLines(true),
    `    return {"allowed": ${undecidable ? "False" : pred}}`,
  );
}

/** Per-operation audit capture (audit-and-logging.md): an `audited` op records
 *  a who/what/when + before/after wire snapshot.  before/after are the
 *  aggregate's wire projection (`repo.to_wire`) either side of the mutation;
 *  the record is persisted through the repo INSIDE the request session (same
 *  txn as the save) via `record_audit`.  The actor + correlation / scope /
 *  parent ids are stamped from the ambient RequestContext inside record_audit.
 *  Parity with the Hono transactional route + the .NET / Java service insert. */
function auditRecordCall(
  agg: EnrichedAggregateIR,
  op: OperationIR,
  payloads: readonly PayloadIR[],
): string[] {
  return [
    "    await repo.record_audit(",
    `        operation_id=${JSON.stringify(camelId(operationIdOf(payloads, agg, op.name)))},`,
    `        action=${JSON.stringify(op.name)},`,
    `        target_type=${JSON.stringify(agg.name)},`,
    "        target_id=str(id),",
    "        before=__before,",
    "        after=__after,",
    "    )",
  ];
}

/** Whether a mutating route reads the client's `If-Match` for the `token` field
 *  a save-time precondition compares, or undefined when the aggregate declares
 *  none (its `versioned` row-version tag then decides). */
function preconditionIfMatch(agg: EnrichedAggregateIR): boolean | undefined {
  return hasSavePreconditions(agg) ? readsIfMatch(operationVersionCheck(agg)) : undefined;
}

/** Optimistic-concurrency plumbing for a `versioned` aggregate's mutating
 *  route.  Reads the caller's expected version off the `If-Match` header
 *  (absent ⇒ write-time CAS against the loaded version; malformed ⇒ 400) and threads
 *  it to the guarded repository save, which raises ConcurrencyError → 409 when
 *  the stored version no longer matches.  A non-versioned aggregate keeps the
 *  bare `save` and emits nothing extra (byte-identical). */
function versionedSave(
  agg: EnrichedAggregateIR,
  foundVar = instanceVar(agg),
): { ifMatch: string[]; save: string } {
  if (!(preconditionIfMatch(agg) ?? aggregateIsVersioned(agg))) {
    return { ifMatch: [], save: `    await repo.save(${foundVar})` };
  }
  return {
    // Absent or `*` ⇒ write-time CAS against the loaded version; a malformed
    // header is a 400 (RFC 9110 13.1.1).
    ifMatch: [`    __expected = ${H.parse_if_match}(request)`],
    save: `    await repo.save(${foundVar}, expected_version=__expected)`,
  };
}

/** A `money` field of a payload success variant rides as the fixed-scale
 *  string (RS-12) — the tagged dict holds the `Decimal`. */
function unionMoneyReturn(variants: TypeIR[], ctx: EnrichedBoundedContextIR): string[] {
  return unionMoneyArms(variants, ctx).flatMap((arm) => {
    const enc = arm.keys.map((k) => {
      const access = `result[${JSON.stringify(k.key)}]`;
      return `${JSON.stringify(k.key)}: ${pyMoneyValue(k, access, true)}`;
    });
    return [
      `    if result["type"] == ${JSON.stringify(arm.tag)}:`,
      `        return {**result, ${enc.join(", ")}}`,
    ];
  });
}

/** Serialize a scalar operation-return domain value to its wire form —
 *  the same per-scalar handling the repository's `to_wire` projection uses:
 *  money → its canonical decimal string (`money_str`), datetime → ISO-8601
 *  (`iso`), every other scalar rides as-is.  Optionals guard `None` so a
 *  `T?` return doesn't feed `None` into the string helper. */
export function pyScalarReturnToWire(expr: string, t: TypeIR): string {
  const inner = t.kind === "optional" ? t.inner : t;
  if (
    inner.kind === "primitive" &&
    (inner.name === "money" || inner.name === "datetime" || inner.name === "date")
  ) {
    const wire =
      inner.name === "money"
        ? numericEncode(PY_NUMERIC, "money", "dto-map", expr)
        : inner.name === "date"
          ? pyCalendarDateWire(expr)
          : `${H.iso}(${expr})`;
    return t.kind === "optional" ? `${wire} if ${expr} is not None else None` : wire;
  }
  return expr;
}

/** The success answer of a union-returning operation route.  The aggregate's
 *  own arm (`return this`) carries only its tag from the domain method; the
 *  route answers the aggregate's wire projection under that tag. */
function hostArmReturn(agg: EnrichedAggregateIR, op: OperationIR): string[] {
  const rt = op.returnType;
  const host =
    rt?.kind === "union" && rt.variants.some((v) => v.kind === "entity" && v.name === agg.name);
  if (!host) return ["    return result"];
  const tag = JSON.stringify(agg.name);
  // Read back after the save: the saved row carries the version the save
  // advanced to.
  return [
    `    if result["type"] == ${tag}:`,
    `        return {"type": ${tag}, **repo.to_wire(await repo.get_by_id(${instanceVar(agg)}.id))}`,
    "    return result",
  ];
}

function operationRoute(
  agg: EnrichedAggregateIR,
  op: OperationIR,
  ctx: EnrichedBoundedContextIR,
  apiOp: ApiOperationIR,
): string {
  // Exception-less operation (`operation foo(): X or NotFound`): the
  // route intercepts each error variant and translates it to an
  // RFC-7807 ProblemDetails at its mapped status; success rides as the
  // tagged dict the statement renderer produced (exception-less.md).
  if (op.returnType?.kind === "union") {
    const errorTags = op.returnType.variants
      .map((v) => variantTag(v))
      .filter((tag) => ctx.payloads.some((pl) => pl.name === tag && pl.kind === "error"));
    const translations = errorTags.flatMap((tag) => [
      `    if result["type"] == ${JSON.stringify(tag)}:`,
      ...pyErrorVariantReturn({
        ctx,
        fieldValue: (f) => `result[${JSON.stringify(f)}]`,
        tag,
        overrides: ctx.errorStatusOverrides,
        jsonResponseRef: H.JSONResponse,
        bodyHead: "**result, ",
        indent: "        ",
      }),
    ]);
    const usesUser = operationBodyUsesCurrentUser(op);
    const gateUsesUser = operationGatesUseCurrentUser(op);
    // Update stamps apply right before the persist; a principal-referencing
    // stamp needs `current_user` bound (the route already takes `request`).
    const stampUpdateUsesUser = stampUsesUser(agg, "update");
    const callArgs = [
      ...op.params.map((p) => pyWireToDomain(`body.${pythonWireIdent(p.name)}`, p.type, ctx)),
    ];
    if (usesUser) callArgs.push("current_user");
    const vsave = versionedSave(agg);
    return lines(
      // NAMED FIX (unification): the declared set now includes the union
      // error arms' statuses — this route always ANSWERED them (the
      // ProblemDetails translations below) but never declared them.
      `@router.post("${relativeOpPath(apiOp)}", response_model=None, operation_id="${camelId(operationIdOf(ctx.payloads, agg, op.name))}"${derivedResponsesKwarg(apiOp, { variants: op.returnType.variants, ctx })})`,
      `async def ${snake(op.name)}_${snake(agg.name)}(${[ID_PARAM, ...opBodyParam(agg, op, ctx.payloads), PY_REQUEST_PARAM, "session: SessionDep"].join(", ")}) -> dict[str, object] | ${H.JSONResponse}:`,
      usesUser || gateUsesUser || stampUpdateUsesUser ? PY_USER_BIND : null,
      ...requiresGate(agg, op, ctx, "row-free"),
      "    repo = _repo(session)",
      `    ${instanceVar(agg)} = await repo.${cmdLoad(agg)}(${pyIdType(agg.name)}(id))`,
      `    ${PY.log}("info", "operation_invoked", aggregate=${JSON.stringify(agg.name)}, op=${JSON.stringify(op.name)}, id=id)`,
      `    ${H.record_domain_operation}(${JSON.stringify(agg.name)}, ${JSON.stringify(op.name)})`,
      ...requiresGate(agg, op, ctx),
      ...whenGate(agg, op),
      commandAudited(op) ? `    __before = repo.to_wire(${instanceVar(agg)})` : null,
      `    result = ${instanceVar(agg)}.${pythonIdent(op.name)}(${callArgs.join(", ")})`,
      // An error leaves no trace (D-FAILURE-MODEL): it answers before the
      // stamp, the save and the audit row, so the loaded aggregate is dropped.
      ...translations,
      hasStamp(agg, "update") ? stampCall(agg, "update", instanceVar(agg)) : null,
      ...vsave.ifMatch,
      vsave.save,
      commandAudited(op) ? `    __after = repo.to_wire(${instanceVar(agg)})` : null,
      ...(commandAudited(op) ? auditRecordCall(agg, op, ctx.payloads) : []),
      ...unionMoneyReturn(op.returnType.variants, ctx),
      ...hostArmReturn(agg, op),
    );
  }
  // currentUser-gated ops read the actor the auth middleware stashed on
  // the request scope and thread it as the trailing domain argument; a
  // `requires`-guarded op additionally declares its 403 outcome.
  const usesUser = operationBodyUsesCurrentUser(op);
  const gateUsesUser = operationGatesUseCurrentUser(op);
  // Update stamps apply right before the persist; a principal-referencing
  // stamp threads `current_user` off the request scope (and takes `request`).
  const stampUpdateUsesUser = stampUsesUser(agg, "update");
  const versioned = preconditionIfMatch(agg) ?? aggregateIsVersioned(agg);
  const needsRequest = usesUser || gateUsesUser || stampUpdateUsesUser || versioned;
  const opSig = [
    ID_PARAM,
    ...opBodyParam(agg, op, ctx.payloads),
    ...(needsRequest ? [PY_REQUEST_PARAM] : []),
    "session: SessionDep",
  ].join(", ");
  // A merge-patch update (RS-47) passes the stored value for every key the
  // body left out.  A required field's `None` can only mean absent (the model
  // refused an explicit null); an optional one asks `model_fields_set`.
  const callArgs = op.params.map((p) => opArgExpr(agg, op, p, ctx));
  if (usesUser) callArgs.push("current_user");
  const vsave = versionedSave(agg);
  // A scalar (non-void, non-union) return type — `operation describe(): string`.
  // Structurally a one-success / zero-error union: capture the returned domain
  // value exactly as the union arm does (`result = found.<op>(...)`), serialize
  // it to wire, and answer 200 with the value declared as `response_model` (so
  // it lands in the OpenAPI spec), instead of the 204 that discarded it.
  if (op.returnType) {
    // An operation answering its own aggregate (`return this`) answers the
    // aggregate's wire projection, as the GET route does.
    const hostReturn = op.returnType.kind === "entity" && op.returnType.name === agg.name;
    const wireType = responsePyType(op.returnType, ctx);
    const annotation = hostReturn ? "dict[str, object]" : wireType;
    return lines(
      `@router.post("${relativeOpPath(apiOp)}", response_model=${wireType}, operation_id="${camelId(operationIdOf(ctx.payloads, agg, op.name))}"${derivedResponsesKwarg(apiOp)})`,
      `async def ${snake(op.name)}_${snake(agg.name)}(${opSig}) -> ${annotation}:`,
      usesUser || gateUsesUser || stampUpdateUsesUser ? PY_USER_BIND : null,
      ...requiresGate(agg, op, ctx, "row-free"),
      "    repo = _repo(session)",
      `    ${instanceVar(agg)} = await repo.${cmdLoad(agg)}(${pyIdType(agg.name)}(id))`,
      `    ${PY.log}("info", "operation_invoked", aggregate=${JSON.stringify(agg.name)}, op=${JSON.stringify(op.name)}, id=id)`,
      `    ${H.record_domain_operation}(${JSON.stringify(agg.name)}, ${JSON.stringify(op.name)})`,
      ...requiresGate(agg, op, ctx),
      ...whenGate(agg, op),
      commandAudited(op) ? `    __before = repo.to_wire(${instanceVar(agg)})` : null,
      hostReturn
        ? `    ${instanceVar(agg)}.${pythonIdent(op.name)}(${callArgs.join(", ")})`
        : `    result = ${instanceVar(agg)}.${pythonIdent(op.name)}(${callArgs.join(", ")})`,
      hasStamp(agg, "update") ? stampCall(agg, "update", instanceVar(agg)) : null,
      ...vsave.ifMatch,
      vsave.save,
      commandAudited(op) ? `    __after = repo.to_wire(${instanceVar(agg)})` : null,
      ...(commandAudited(op) ? auditRecordCall(agg, op, ctx.payloads) : []),
      hostReturn
        ? `    return repo.to_wire(await repo.get_by_id(${instanceVar(agg)}.id))`
        : `    return ${pyScalarReturnToWire("result", op.returnType)}`,
    );
  }
  return lines(
    `@router.post("${relativeOpPath(apiOp)}", status_code=204, operation_id="${camelId(operationIdOf(ctx.payloads, agg, op.name))}"${derivedResponsesKwarg(apiOp)})`,
    `async def ${snake(op.name)}_${snake(agg.name)}(${opSig}) -> ${H.Response}:`,
    usesUser || gateUsesUser || stampUpdateUsesUser ? PY_USER_BIND : null,
    ...requiresGate(agg, op, ctx, "row-free"),
    "    repo = _repo(session)",
    `    ${instanceVar(agg)} = await repo.${cmdLoad(agg)}(${pyIdType(agg.name)}(id))`,
    `    ${PY.log}("info", "operation_invoked", aggregate=${JSON.stringify(agg.name)}, op=${JSON.stringify(op.name)}, id=id)`,
    `    ${H.record_domain_operation}(${JSON.stringify(agg.name)}, ${JSON.stringify(op.name)})`,
    ...requiresGate(agg, op, ctx),
    ...whenGate(agg, op),
    commandAudited(op) ? `    __before = repo.to_wire(${instanceVar(agg)})` : null,
    `    ${instanceVar(agg)}.${pythonIdent(op.name)}(${callArgs.join(", ")})`,
    hasStamp(agg, "update") ? stampCall(agg, "update", instanceVar(agg)) : null,
    ...vsave.ifMatch,
    vsave.save,
    commandAudited(op) ? `    __after = repo.to_wire(${instanceVar(agg)})` : null,
    ...(commandAudited(op) ? auditRecordCall(agg, op, ctx.payloads) : []),
    `    return ${H.Response}(status_code=204)`,
  );
}

/** A find's query parameter in a route signature.  The parameter NAME is the
 *  wire query key, so a key that is a python keyword (`def`) binds under the
 *  escaped identifier with the key restored by `Query(alias=…)` (eval item 6,
 *  ruling D2); every other parameter is byte-identical. */
export function pyQueryParam(name: string, type: string): string {
  if (!pythonWireNeedsAlias(name)) return `${name}: ${type}`;
  return `${pythonWireIdent(name)}: ${H.Annotated}[${type}, ${H.Query}(alias=${JSON.stringify(name)})]`;
}

function _findRoute(
  agg: EnrichedAggregateIR,
  find: import("../../ir/types/loom-ir.js").FindIR,
  ctx: EnrichedBoundedContextIR,
  apiOp: ApiOperationIR,
): string {
  const findSnake = pythonIdent(find.name);
  const isList = find.returnType.kind === "array";
  // A currentUser-scoped find (`where … == currentUser.x`) reads the
  // actor off the request scope and passes it as the trailing repo arg.
  const usesUser = findUsesCurrentUser(find);
  // A `requires` authorization gate (default-deny) runs before the query and
  // raises ForbiddenError (→ 403) when the predicate fails — the read-side twin
  // of a read `requires` gate.  It needs the principal bound when it reads currentUser.
  const gateUsesUser =
    !!ladderPredicates(findLadder(find))[0] &&
    exprUsesCurrentUser(ladderPredicates(findLadder(find))[0]);
  const needsUser = usesUser || gateUsesUser;
  const userBind = needsUser ? PY_USER_BIND : null;
  const gateLines: LinesPart = ladderPredicates(findLadder(find))[0]
    ? [
        // renderPyNegatedGuard so a bare `.contains(...)` membership gate emits
        // `x not in y` rather than `not (x in y)` (ruff E713) — the same helper
        // the operation/workflow/projection `requires` guards use.
        `    if ${renderPyNegatedGuard(ladderPredicates(findLadder(find))[0])}:`,
        `        raise ${PY.ForbiddenError}(${JSON.stringify(`Forbidden: find ${find.name}`)})`,
      ]
    : null;
  const params = find.params.map((p) => pyQueryParam(p.name, paramPyType(p.type, ctx)));
  const sig = [...params, ...(needsUser ? [PY_REQUEST_PARAM] : []), "session: SessionDep"].join(
    ", ",
  );
  const args = [
    ...find.params.map((p) => pyWireToDomain(pythonWireIdent(p.name), p.type, ctx)),
    ...(usesUser ? ["current_user"] : []),
  ].join(", ");
  const opId = camelId(opFind(agg.name, find.name));
  const unionSpec = findUnionSpec(find.returnType, agg.name, ctx);
  if (unionSpec) {
    const sig = [...params, PY_REQUEST_PARAM, "session: SessionDep"].join(", ");
    // The absent variant's HTTP status: `none` rides the AggregateNotFoundError
    // → 404 handler; an `error` payload becomes a ProblemDetails at its mapped
    // status.  Declared on the OpenAPI route so the error response is typed
    // (was missing) and the 200 is the SUCCESS variant directly — never a
    // tagged union (exception-less.md §4).
    const absent =
      unionSpec.absent.kind === "none"
        ? [
            `    if (${instanceVar(agg)} := await repo.${findSnake}(${args})) is None:`,
            `        raise ${H.AggregateNotFoundError}(${JSON.stringify(FIND_ABSENT_DETAIL)})`,
          ]
        : (() => {
            const tag = unionSpec.absent.tag;
            const resourceExt = unionSpec.absent.hasResource
              ? `"resource": ${JSON.stringify(agg.name)}, `
              : "";
            return [
              `    if (${instanceVar(agg)} := await repo.${findSnake}(${args})) is None:`,
              ...pyErrorVariantReturn({
                ctx,
                fieldValue: () => JSON.stringify(agg.name),
                tag,
                overrides: ctx.errorStatusOverrides,
                jsonResponseRef: H.JSONResponse,
                bodyHead: resourceExt,
                indent: "        ",
              }),
            ];
          })();
    return lines(
      // The union arm's declared set (incl. the gated 403 and the resolved
      // absent status) comes from the derivation — the same numbers the
      // RUNTIME translation above answers with, so the two cannot drift.
      // (This decorator was the two-arms landmine: hand-built separately from
      // the optional arm, it once published [404] while its sibling published
      // [403].)
      `@router.get("${relativeOpPath(apiOp)}", response_model=${agg.name}Response, operation_id="${opId}"${derivedResponsesKwarg(apiOp)})`,
      `async def ${findSnake}_${routeSegmentFor(agg.name)}(${sig}) -> dict[str, object] | ${H.JSONResponse}:`,
      userBind,
      gateLines,
      "    repo = _repo(session)",
      ...absent,
      // Found → the success variant directly (untagged); a single-success union
      // find is wire-identical to `<Agg>?` / `<Agg> option`.
      `    return ${wireResp(agg, instanceVar(agg))}`,
    );
  }
  const paged = pagedReturn(find.returnType);
  if (paged) {
    // Defaulted params last (python syntax) — FastAPI is order-agnostic.
    const pagedSig = [
      ...params,
      ...(needsUser ? [PY_REQUEST_PARAM] : []),
      "session: SessionDep",
      ...PY_PAGED_CONTROLS,
      // Server-side sort controls (M-T2.6) — the repo whitelists `sort`.
      `sort: str = "id"`,
      `dir: str = "asc"`,
    ].join(", ");
    const callArgs = [
      ...find.params.map((p) => pyWireToDomain(pythonWireIdent(p.name), p.type, ctx)),
      ...(usesUser ? ["current_user"] : []),
      "page",
      "pageSize",
      "sort",
      "dir",
    ];
    return lines(
      `@router.get("${relativeOpPath(apiOp)}", response_model=${paged.name}, operation_id="${opId}"${derivedResponsesKwarg(apiOp)})`,
      `async def ${findSnake}_${routeSegmentFor(agg.name)}(${pagedSig}) -> dict[str, object]:`,
      userBind,
      gateLines,
      "    repo = _repo(session)",
      `    result = await repo.${findSnake}(${callArgs.join(", ")})`,
      "    return {",
      `        "items": [${wireResp(agg, instanceVar(agg))} for ${instanceVar(agg)} in result.items],`,
      '        "page": result.page,',
      '        "pageSize": result.page_size,',
      '        "total": result.total,',
      '        "totalPages": result.total_pages,',
      "    }",
    );
  }
  if (isList) {
    return lines(
      `@router.get("${relativeOpPath(apiOp)}", response_model=${SCHEMA_NAMES.listResponse(agg.name)}, operation_id="${opId}"${derivedResponsesKwarg(apiOp)})`,
      `async def ${findSnake}_${routeSegmentFor(agg.name)}(${sig}) -> list[dict[str, object]]:`,
      userBind,
      gateLines,
      "    repo = _repo(session)",
      `    return [${wireResp(agg, instanceVar(agg))} for ${instanceVar(agg)} in await repo.${findSnake}(${args})]`,
    );
  }
  return lines(
    `@router.get("${relativeOpPath(apiOp)}", response_model=${agg.name}Response, operation_id="${opId}"${derivedResponsesKwarg(apiOp)})`,
    `async def ${findSnake}_${routeSegmentFor(agg.name)}(${sig}) -> dict[str, object]:`,
    userBind,
    gateLines,
    "    repo = _repo(session)",
    `    ${instanceVar(agg)} = await repo.${findSnake}(${args})`,
    `    if ${instanceVar(agg)} is None:`,
    `        raise ${H.AggregateNotFoundError}("not_found")`,
    `    return ${wireResp(agg, instanceVar(agg))}`,
  );
}

/** The re-encoded value at `access` for one money position.  The tagged
 *  result is a `dict[str, object]`, so a top-level read is cast to the type it
 *  holds for `mypy --strict`; a value object is rebuilt as its wire dict, every
 *  declared field present and each money position encoded in turn. */
export function pyMoneyValue(k: UnionMoneyKey, access: string, fromDict: boolean): string {
  let wire: string;
  if (k.kind === "money") {
    const typed = fromDict ? `${PY.cast}(${PY.Decimal}, ${access})` : access;
    wire = numericEncode(PY_NUMERIC, "money", "dto-map", typed);
  } else if (k.kind === "instant") {
    wire = pyInstantWire(fromDict ? `${PY.cast}(${PY.datetime}, ${access})` : access);
  } else {
    const vo = fromDict ? `${PY.cast}(${pyVoOrEnum(k.voName)}, ${access})` : access;
    const entries = k.fields.map((f) => {
      const read = `${vo}.${pythonIdent(f.name)}`;
      return `${JSON.stringify(f.name)}: ${f.money ? pyMoneyValue(f.money, read, false) : read}`;
    });
    wire = `{${entries.join(", ")}}`;
  }
  return k.optional ? `None if ${access} is None else ${wire}` : wire;
}
