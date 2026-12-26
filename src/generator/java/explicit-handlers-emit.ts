// ---------------------------------------------------------------------------
// Explicit application/transport layer → Java / Spring emission
// (unfoldable-api-derivation.md, Layers 3-4 — the Java sibling of the
// .NET emitter in ../dotnet/explicit-handlers-emit.ts).
//
// Reads the explicit `commandHandler` / `queryHandler` context members and the
// `route <METHOD> "<path>" -> <Ctx>.<Handler>` api bindings and emits them
// onto the SAME repository seam the backend already uses —
// no mediator, no marker records:
//
//   commandHandler  → a `@Service @Transactional` bean with a `handle(...)`
//                     method, constructor-injected `<Agg>Repository` fields.
//   queryHandler    → the same, `@Transactional(readOnly = true)`.
//   route <M> <p>   → a `@RestController` per served api whose actions coerce
//                     the wire path params into the domain types and call the
//                     handler bean directly.
//
// PARALLEL emitter (the reuse fork): it reuses the shared workflow statement
// spine (`renderWorkflowStmtChunks` + `javaWorkflowStmtTarget`, from
// emit/workflow.ts) but writes its own handler shell, leaving the workflow
// emitter untouched.  The handler body renders the workflow
// statements + exit-saves, then `return <returnValue>` (the handler IR's own
// field — the workflow stmt target has no return arm).
//
// Java takes NO command-param rewrite (unlike .NET's renderExprWithCmdParams):
// a handler param is a domain-typed `handle(...)` method parameter, so a `param`
// ref renders as its bare name and the route controller coerces the wire path
// param into the domain type at the call site (`new <Agg>Id(id)`).
//
// Route param binding (the Java sibling of .NET's): a handler param
// bound by a `{token}` in the route path stays URL-bound (id → wire type coerced
// back with `new <Agg>Id`); every other param rides in one `<Handler>Body`
// `@RequestBody` record (a domain-typed record emitted alongside the controller,
// package-private so it can share the controller file — Java allows at most one
// public top-level type per file).  The handler call args keep declared order:
// path coercions and `body.<name>()` accessors interleaved.
// v1 scope: full response-DTO projection rides with the contract-scaffold layer.
// ---------------------------------------------------------------------------

import { createInputFields } from "../../ir/enrich/wire-projection.js";
import { dispatchedRecord } from "../../ir/plan/command-bus.js";
import { type HandlerHatch, type HatchHost, handlerHatch } from "../../ir/plan/handler-hatch.js";
import {
  bodyIsolation,
  handlerNeedsCurrentUser,
  handlerScope,
  namesBound,
  reposNeeded,
} from "../../ir/plan/index.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import { pageMethodName, queryMethodName } from "../../ir/plan/query-method.js";
import { handlerMergePatchRecords, routedRequestSlot } from "../../ir/plan/request-slot.js";
import { handlerConcurrency, routeConcurrency } from "../../ir/plan/route-concurrency.js";
import { resolveRoute, sentHandler } from "../../ir/plan/route-handler.js";
import { routeSuccess } from "../../ir/plan/route-success.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  ApiIR,
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  ParamIR,
  PayloadIR,
  QueryHandlerIR,
  RouteIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../ir/types/wire-types.js";
import { operationNameOf } from "../../ir/util/declared-request.js";
import {
  domainServicesCalled,
  isReadingServiceOp,
} from "../../ir/util/domain-service-read-repos.js";
import { entryResult } from "../../ir/util/entry-result.js";
import {
  normalizeHandlerReturn,
  requestRecordFor,
  returnsBuiltRecord,
  routedAbsenceAnswers404,
} from "../../ir/util/handler-contracts.js";
import {
  type PagedRunStmt,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGates,
  pagedRunGatesUseCurrentUser,
  pagedRunReadsList,
  pagedRunSortDefault,
  requirePagedRunStmt,
} from "../../ir/util/paged-run.js";
import { valueObjectPool } from "../../ir/util/reachable-types.js";
import {
  routedErrorStatuses,
  routedParamBindings,
  routedParamSource,
} from "../../ir/util/routed-handler.js";
import { walkWorkflowStmtsDeep, workflowEmits } from "../../ir/util/walk.js";
import { writeScopeContext } from "../../ir/util/write-scope-guards.js";
import { lines } from "../../util/code-builder.js";
import { hatchStub } from "../../util/hatch.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { explicitRoutePath } from "../_api/explicit-route-mount.js";
import { isServerSourcedDefault } from "../_frontend/server-default.js";
import { HOOK_CONTRACT_NOTE } from "../_hatch-note.js";
import { javaProjectRef, javaRef } from "../_imports/java.js";
import { javaLogEvent } from "../_obs/render-java.js";
import { opUnionResponses } from "../_payload/union-wire.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { collectUnionFindLets, renderWorkflowStmtChunks } from "../_workflow/stmt-target.js";
import { javaAuditApiPkg, javaHistoryServiceField } from "./emit/audit-history.js";
import { JAVA_FIND_ABSENCE_THROW, javaPagedQueryParams } from "./emit/common.js";
import {
  entryControllerJava,
  entryErrorTestJava,
  entryResultJavaLines,
  entryUnionFiles,
  entryUnionJava,
} from "./emit/entry-result.js";
import {
  type JavaRouteDoc,
  javaRouteDocAnnotations,
  renderJavaUnionDocFiles,
  unionErrorExtensions,
  unionSuccessClass,
} from "./emit/openapi-docs.js";
import {
  JAVA_PROJECTION_READS_FIELD,
  javaProjectionReadsClass,
  javaProjectionWireMethod,
} from "./emit/projection-reads.js";
import { createFieldValue, operationParamValue } from "./emit/service.js";
import { javaCommandValidatorNames } from "./emit/validator.js";
import { domainToWire, JAVA_PRIMITIVES, javaIdValueType, wireToDomainGuards } from "./emit/wire.js";
import {
  boundLocal,
  domainServiceUnionPkgOf,
  javaPublishDrained,
  javaWorkflowStmtTarget,
  repoField,
  withLetLocals,
  workflowBodyDerefNames,
} from "./emit/workflow.js";
import { JAVA_INSTANCE_READS_FIELD, javaInstanceReadsClass } from "./emit/workflow-instances.js";
import { type SentRecordResolver, workflowBodies } from "./emit/workflow-send.js";
import {
  AUDIT_RECORDS_FIELD,
  HTTP_METRICS_FIELD,
  javaHandlerAnnouncer,
} from "./handler-history.js";
import {
  externDomainImports,
  javaHatchCtxName,
  javaHatchReposName,
  javaHatchRequestType,
  renderHatchCtx,
  renderHatchHandlerClass,
  renderHatchInput,
  renderHatchRepositories,
} from "./hatch-wrapper.js";
import { isMangled, javaLocals, localOf, movedLocalOrUndefined } from "./java-ident.js";
import { javaIdRef } from "./java-symbols.js";
import {
  apiPkg,
  authPkg,
  configPkg,
  kernelPkg,
  platformPersistencePkg,
  projectTypesImport,
} from "./layout.js";
import { type JavaRenderContext, renderJavaExpr, renderJavaType } from "./render-expr.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The publisher an emitting handler injects (spelled fully qualified: the
 *  handler bean's import header is hand-assembled). */
const APP_EVENT_PUBLISHER = "org.springframework.context.ApplicationEventPublisher";
const EVENT_PUBLISHER = "eventPublisher";

const ENTITY_MANAGER = javaRef("jakarta.persistence", "EntityManager");
const JSON_MAPPER = javaRef("tools.jackson.databind.json", "JsonMapper");
const JSON_PROPERTY = javaRef("com.fasterxml.jackson.annotation", "JsonProperty");

/** The aggregates a handler body loads / saves — its injected
 *  `<Agg>Repository` fields (repo-let loads + exit-saves).  Same derivation the
 *  shared workflow stmt target uses for its field/method names.
 *
 *  Rides `walkWorkflowStmtsDeep` (wave-2 packet 2.3): the hand-rolled
 *  if/else-if chain this replaced re-derived the "which kinds nest further
 *  bodies" fact `walk.ts` already owns exhaustively. */
function reposUsed(h: Handler): string[] {
  return [...new Set(reposNeeded([h.statements], h.savesAtExit).map((r) => r.aggName))];
}

/** A handler's params FLATTENED for the `handle(...)` signature + request
 *  body: a `command`/`query` RECORD param expands to its request fields (each
 *  a flat domain param named `<field>`, identical to a hand-written flat
 *  param); every other param (a path-bound id / scalar / value object) passes
 *  through unchanged. */
function flatHandlerParams(h: Handler, ctx: EnrichedBoundedContextIR): ParamIR[] {
  const out: ParamIR[] = [];
  for (const p of h.params) {
    const rec = requestRecordFor(p.type, ctx);
    if (rec) for (const f of rec.fields) out.push({ name: f.name, type: f.type });
    else out.push({ name: p.name, type: p.type });
  }
  return out;
}

/** The record-param NAMES of a handler — the refs whose `.field` member access
 *  reads the flattened flat param directly (`cmd.code` → `code`).  Feeds the
 *  render context's `recordParams`, so the body renderer collapses the access. */
function recordParamNames(h: Handler, ctx: EnrichedBoundedContextIR): ReadonlySet<string> {
  return new Set(h.params.filter((p) => requestRecordFor(p.type, ctx)).map((p) => p.name));
}

/** A handler's render context — the base one for a flat-param handler (reused so
 *  the output stays byte-identical), or a `recordParams`-carrying context when
 *  the handler takes a `command`/`query` record (so `cmd.<field>` collapses to
 *  the flattened flat param). */
function handlerRenderCtx(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  /** resourceName → resource-client class, so a resource-op in the handler body
   *  renders as `S3Resources.salesFilesPut(...)`.  Without it `renderJavaExpr`
   *  THREW "reached the Java renderer without a resource class mapping" at
   *  generate time — on a body site the IR gate declares legal. */
  resourceClasses?: Map<string, string>,
): JavaRenderContext {
  const records = recordParamNames(h, ctx);
  const resources = resourceClasses?.size ? { resourceClasses } : undefined;
  // `serviceReading` is what makes a READING-tier `domain-service` call render
  // as an instance call against the injected bean (`registration.isHolderFree(x)`)
  // instead of the static `Registration.isHolderFree(x)` a pure service emits.
  // The workflow emitter threads it too; without it a handler calling a
  // reading service emits a static call into a bean with no static member and
  // no import — "cannot find symbol", twice.  A handler that calls NO reading
  // service resolves `false` for every ref and keeps the static shape.
  const serviceReading = (service: string, op: string): boolean =>
    isReadingServiceOp(ctx.domainServices ?? [], service, op);
  return {
    thisName: "this",
    serviceReading,
    queryMethod: (retrieval) => queryMethodName(ctx, retrieval),
    ...(records.size > 0 ? { recordParams: records } : {}),
    ...resources,
  };
}

// --- Extern handler (bodyless) — port + scaffold-once impl bean -------------
// An `extern` handler has no DSL body: the generated `<Name>Handler` @Service
// (`./hatch-wrapper.ts`, from the plan fact `handlerHatch`) runs the gates, the
// unit of work, the commit and the events, and calls a `<Name>Port` as
// `handle(request, ctx)` — the port the user's scaffold-once `<Name>HandlerImpl` @Service supplies
// — Spring auto-wires the impl by type (idiomatic DI, no explicit registration).
// The `<Name>Port` method + `<Name>HandlerImpl` @Override make a signature
// mismatch a COMPILE error after a regenerate; a missing impl is caught at
// startup; an unimplemented stub throws loudly at call time.

/** The `<Name>Port` interface the user impl satisfies (regenerated each run). */
function renderExternPort(
  h: Handler,
  hatch: HandlerHatch,
  basePkg: string,
  appPkg: string,
): string {
  const ret = h.returnType ? renderJavaType(h.returnType) : "void";
  return lines(
    `package ${appPkg};`,
    ``,
    ...externDomainImports(basePkg),
    ``,
    `/** Extern-handler contract for \`${h.name}\` — the one external-service call`,
    ` *  this handler wraps.  Implemented by the scaffold-once, user-owned`,
    ` *  \`${h.name}HandlerImpl\` (yours; regeneration never overwrites it).`,
    ` *  ${HOOK_CONTRACT_NOTE} */`,
    `public interface ${h.name}Port {`,
    `    ${ret} handle(${javaHatchRequestType(h, hatch)} request, ${javaHatchCtxName(h)} ctx);`,
    `}`,
    ``,
  );
}

/** The scaffold-once user impl bean — `<Name>HandlerImpl.java` (marker on line
 *  1 → the CLI writer preserves it).  Throws `NotImplementedException` (answered 501) until filled in. */
function renderExternImpl(
  h: Handler,
  hatch: HandlerHatch,
  kind: "commandHandler" | "queryHandler",
  basePkg: string,
  appPkg: string,
): string {
  const ret = h.returnType ? renderJavaType(h.returnType) : "void";
  const msg = `extern ${kind} '${h.name}' is not implemented — fill in ${h.name}HandlerImpl.java`;
  return lines(
    `// This file is yours: it is written only when it is missing, and`,
    `// regeneration never overwrites it, so your implementation survives.`,
    `// Replace the \`throw\` with the extern handler's real logic.  \`ctx\` is what the`,
    `// generated wrapper gives it: the context's repositories inside the handler's`,
    `// unit of work, \`emit\` for its events${hatch.ctx.principal ? ", and the caller" : ""}.`,
    `package ${appPkg};`,
    ``,
    ...externDomainImports(basePkg),
    ``,
    `import org.springframework.stereotype.Service;`,
    ``,
    `@Service`,
    `public class ${h.name}HandlerImpl implements ${h.name}Port {`,
    `    @Override`,
    `    public ${ret} handle(${javaHatchRequestType(h, hatch)} request, ${javaHatchCtxName(h)} ctx) {`,
    `        throw new NotImplementedException(${JSON.stringify(msg)});`,
    `    }`,
    `}`,
    ``,
  );
}

/** Recover the synthesized `repo-run` statement of a paged-run queryHandler
 *  (`queryHandler H(...): <Agg> paged { let r = Repo.run(<Criterion>(args));
 *  return r }`) — carrying the repo/aggregate + the paged FIND method name
 *  (`retrievalName` = `findAllBy<Criterion>`) + the criterion args. */
function pagedRunStmt(h: Handler, ctx: EnrichedBoundedContextIR): PagedRunStmt {
  const run = requirePagedRunStmt(h, ctx.name);
  return run;
}

/** Render a paged-run queryHandler as a `@Service` bean.  It injects the
 *  aggregate's `<Agg>Repository` and returns the domain `Paged<Agg>` from the
 *  synthesized paged FIND method (`findAllBy<Criterion>`); the controller
 *  projects the page items to `<Agg>Response`.  Reuses the paged repo
 *  method (already declared on the wrapper because the synthesized FIND is in
 *  its `finds`). */
function renderPagedRunHandlerClass(
  h: Handler,
  basePkg: string,
  appPkg: string,
  ctx: EnrichedBoundedContextIR,
  entityPkgOf: (agg: string) => string,
  repoPkgOf: (agg: string) => string,
): string {
  const handlerName = `${h.name}Handler`;
  const run = pagedRunStmt(h, ctx);
  const agg = run.aggName;
  // The (flattened) params sit in `handle(...)` beside the fixed paging
  // params and the repository field the body dereferences — a criterion param
  // named `page` / `sort` / … redeclared one (javac "variable page is already
  // defined").  Only a colliding name moves; criterion args follow it.
  const flat = flatHandlerParams(h, ctx);
  const locals = javaLocals(
    flat.map((p) => p.name),
    new Set(["page", "pageSize", "sort", "dir", repoField(agg), agg]),
  );
  const renderCtx: JavaRenderContext = {
    ...handlerRenderCtx(h, ctx),
    paramExpr: (n) => movedLocalOrUndefined(locals, n),
  };
  const critArgs = pagedRunArgs(run).map((a) => renderJavaExpr(a, renderCtx));
  const callArgs = [...critArgs, "page", "pageSize", "sort", "dir"].join(", ");
  const params = flat.map((p) => `${renderJavaType(p.type)} ${localOf(locals, p.name)}`).join(", ");
  const sigParams = [params, "int page", "int pageSize", "String sort", "String dir"]
    .filter(Boolean)
    .join(", ");
  // The handler's `requires` gates (`pagedHandler(requires:)` splices one) —
  // a ForbiddenException (→ 403) before the read; a gate reading `currentUser`
  // resolves the actor through the injected accessor.
  const usesUser = pagedRunGatesUseCurrentUser(h);
  const forbidden = javaRef(kernelPkg(basePkg), "ForbiddenException");
  const gateLines = pagedRunGates(h).map(
    (g) =>
      `        if (!(${renderJavaExpr(g.expr, renderCtx)})) throw new ${forbidden}(${JSON.stringify(`Forbidden: ${g.source}`)});`,
  );
  const repo = `${agg}Repository ${repoField(agg)}`;
  const ctorParams = usesUser ? `${repo}, CurrentUserAccessor currentUserAccessor` : repo;
  const ePkg = entityPkgOf(agg);
  const rPkg = repoPkgOf(agg);
  const aggImports = [
    ePkg !== appPkg ? `import ${ePkg}.${agg};` : null,
    rPkg !== appPkg ? `import ${rPkg}.${agg}Repository;` : null,
  ].filter((l): l is string => l !== null);
  return lines(
    `package ${appPkg};`,
    ``,
    `import org.springframework.stereotype.Service;`,
    `import org.springframework.transaction.annotation.Transactional;`,
    ``,
    ...aggImports,
    usesUser ? `import ${authPkg(basePkg)}.CurrentUserAccessor;` : null,
    `import ${kernelPkg(basePkg)}.Paged;`,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    ``,
    `@Service`,
    `@Transactional(readOnly = true)`,
    `public class ${handlerName} {`,
    `    private final ${agg}Repository ${repoField(agg)};`,
    usesUser ? `    private final CurrentUserAccessor currentUserAccessor;` : null,
    ``,
    `    public ${handlerName}(${ctorParams}) {`,
    `        this.${repoField(agg)} = ${repoField(agg)};`,
    usesUser ? `        this.currentUserAccessor = currentUserAccessor;` : null,
    `    }`,
    ``,
    `    public Paged<${javaProjectRef(agg)}> handle(${sigParams}) {`,
    usesUser ? `        var currentUser = currentUserAccessor.user();` : null,
    ...gateLines,
    // The whole collection pages through the repository's own list read.
    `        return ${repoField(agg)}.${pagedRunReadsList(run) ? "findAllPaged" : pageMethodName(ctx, agg, pagedRunFindName(run))}(${callArgs});`,
    `    }`,
    `}`,
    ``,
  );
}

/** The Java type `handle(...)` answers: the wire union of an expected-failure
 *  result, a projection's response, the built-record map, the normalized return
 *  type, or `void`.  A scaffolded read DECLARES a `<Agg>Response` return, but
 *  the body still produces the domain entity (the controller projects at the
 *  boundary), so the type rides `normalizeHandlerReturn`; a hand-written
 *  handler answers its declared return type. */
function handlerResultJava(h: Handler, ctx: EnrichedBoundedContextIR): string {
  if (h.extern) return h.returnType ? renderJavaType(h.returnType) : "void";
  const er = entryResult(h);
  const projRet = projectionReturnOf(h);
  const internalRet = normalizeHandlerReturn(h.returnType, ctx);
  if (er && h.returnType?.kind === "union") return entryUnionJava(h.returnType);
  if (projRet) {
    const row = `${DOMAIN_NAMES.java.type(projRet.name)}Response`;
    return projRet.many ? `${javaRef("java.util", "List")}<${row}>` : row;
  }
  if (returnsBuiltRecord(internalRet)) return `${javaRef("java.util", "Map")}<String, Object>`;
  return internalRet ? renderJavaType(internalRet) : "void";
}

/** Render one `commandHandler` / `queryHandler` as a `@Service` bean. */
function renderHandlerClass(
  h: Handler,
  kind: "command" | "query",
  basePkg: string,
  appPkg: string,
  ctx: EnrichedBoundedContextIR,
  entityPkgOf: (agg: string) => string,
  repoPkgOf: (agg: string) => string,
  resources?: { classes: Map<string, string>; pkg: string },
  /** The package the generated `domainService` classes land in — the same
   *  `pkgFor("domain-service")` the workflow emitter receives as
   *  `wctx.domainServicePkg`.  Absent (or equal to this package) ⇒ no import
   *  line, which is the pre-rev.4 shape for a system with no domain service. */
  domainServicePkg?: string,
  /** The package each aggregate's `<Agg>Service` lands in — a history read
   *  injects the service to call its `history<Agg>`. */
  servicePkgOf?: (agg: string) => string,
  /** The package each aggregate's `<Agg>Response` lands in. */
  responsePkgOf?: (agg: string) => string,
  /** A workflow `send` reaches this handler, so it may run inside a
   *  transaction its caller holds: an expected-failure answer then rolls back
   *  to a savepoint taken on entry instead of the whole transaction. */
  joined = false,
  /** The principal's declared `user` fields on an authed deployable, which an
   *  audit row names as its actor; absent otherwise. */
  actorFields?: readonly string[],
): string {
  const handlerName = `${h.name}Handler`;
  // A history read (`let h = Orders.history(id)`) calls the aggregate
  // service's history read, so the handler injects that service.
  const historyAggs = new Set<string>();
  // A workflow instance read calls the context's instance-read service.
  let readsInstances = false;
  // A folded projection read calls the context's projection-read service.
  let readsProjections = false;
  const instanceReads = javaInstanceReadsClass(ctx);
  for (const st of h.statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "history-let") historyAggs.add(n.aggName);
      if (n.kind === "instance-let") readsInstances = true;
      if (n.kind === "projection-let") readsProjections = true;
    });

  // Domain services this body calls (domain-services.md rev. 4).  A READING
  // service is a `@Service` bean, so the handler constructor-injects it exactly
  // as `<Ctx>Workflows` does; a PURE service is a static utility class, so only
  // its import is needed.  BOTH were missing before — the pure call had no
  // import either, so `FeeQuote.forAmount(amount)` was "cannot find symbol" in a
  // handler while the identical call compiled in a workflow.
  const calledServices = domainServicesCalled(h.statements, ctx.domainServices ?? [], [
    h.returnValue,
  ]);
  const repoAggs = reposUsed(h);
  // A body that reads `currentUser` (a `requires` gate or an expression)
  // resolves the actor through the injected accessor, as the workflow and
  // paged-run handlers do.
  const usesUser = handlerNeedsCurrentUser(h, ctx);
  // An `emit` collects into `__events`, published through the injected
  // `ApplicationEventPublisher` after the exit saves — the workflow service's
  // event sink.  The bean is `@Transactional`, so AFTER_COMMIT reactors run
  // once the command commits and a rollback discards the events.
  const hasEmit = workflowEmits(h.statements).length > 0;
  const savepoint = joined && !!entryResult(h) && h.returnType?.kind === "union";
  // A handler a send reaches announces what its saves drained: the sender's
  // transaction delivers the events to their `AFTER_COMMIT` listeners.
  const publishes = joined && (h.savesAtExit.length > 0 || hasEmit);

  // The (flattened) params are `handle(...)`'s own parameters, in a method
  // whose body dereferences the injected repository / service fields — a param
  // named like one of them shadows it (`ordersRepository.getById(…)` on an
  // `int`).  `javaLocals` moves only a colliding name to `<name>_`; body refs
  // (and a collapsed `cmd.<field>` read) follow it through `paramExpr`.
  const flat = flatHandlerParams(h, ctx);
  const methodNames = new Set([
    ...workflowBodyDerefNames([h.statements], h.savesAtExit, ctx),
    ...repoAggs.flatMap((a) => [repoField(a), a]),
    ...calledServices.reading.map((s) => DOMAIN_NAMES.java.stem(s)),
    ...calledServices.reading,
    ...calledServices.pure,
    ...(usesUser ? ["currentUser", "currentUserAccessor"] : []),
    ...(hasEmit || publishes ? [EVENT_PUBLISHER] : []),
  ]);
  // A handler that applies a merge patch (RS-47) reads which keys its request
  // carried (`patched`; null means every key was sent).
  const patches = handlerMergePatchRecords(ctx, h).size > 0;
  if (patches) methodNames.add("patched");
  const locals = javaLocals(
    flat.map((p) => p.name),
    methodNames,
  );

  // Body — the shared workflow statement spine, rendered at 8-space indent
  // (method-body depth).  The render context carries the handler's `command`/
  // `query` record params (M-T5.10) so a `cmd.<field>` access collapses to the
  // flattened flat param; a flat-param handler reuses the base context, so its
  // output stays byte-identical.
  // The body's own `let` / repo bindings share the method too — moved off the
  // same names and off the (renamed) params by `withLetLocals`
  // (`let ordersRepository = Orders.getById(id)` shadowed the field its exit
  // save dereferences).
  const renderCtx: JavaRenderContext = withLetLocals(
    {
      ...handlerRenderCtx(h, ctx, resources?.classes),
      paramExpr: (n) => locals.get(n),
      unionPkgOf: domainServiceUnionPkgOf(ctx, domainServicePkg, entityPkgOf),
    },
    namesBound([h.statements]),
    new Set([...methodNames, ...locals.values()]),
  );
  // The write's `If-Match` precondition (`handlerConcurrency`): the client's
  // tag, passed in as `expectedVersion` by a route that read the header, is compared
  // with the loaded row's version right after the load.
  const cc = handlerConcurrency(ctx, h);
  const checksVersion = !!cc?.readsIfMatch;
  const announcer = javaHandlerAnnouncer(ctx, h.savesAtExit, {
    actor: actorFields ? "auditActor()" : "null",
    local: (name) => boundLocal(renderCtx, name),
    repoField,
    snapshot: (agg, expr) => `${agg}Response.from(${expr})`,
  });
  const bodyLines = renderWorkflowStmtChunks(
    h.statements,
    announcer.wrap(
      javaWorkflowStmtTarget(
        ctx,
        renderCtx,
        hasEmit ? "__events" : undefined,
        collectUnionFindLets(h.statements),
        undefined,
        publishes ? EVENT_PUBLISHER : undefined,
        writeScopeContext(h.statements, ctx),
      ),
    ),
    "        ",
  ).flatMap((chunk, i) =>
    cc?.readsIfMatch && i === cc.loadIndex
      ? [
          ...chunk,
          `        if (__expectedVersion != null && ${boundLocal(renderCtx, cc.loadedVar)}.${ROW_VERSION_FIELD}() != __expectedVersion) throw new ${javaRef("org.springframework.orm", "ObjectOptimisticLockingFailureException")}(${javaProjectRef(cc.aggregate.name)}.class, ${renderJavaExpr(cc.idArg, renderCtx)}.value());`,
        ]
      : chunk,
  );
  // The drained events of the exit saves; an expected-failure answer rolls the
  // handler back, so it publishes none of them.
  const drainLines = publishes
    ? h.savesAtExit.map(
        (s) =>
          `        ${javaPublishDrained(
            boundLocal(renderCtx, s.name),
            EVENT_PUBLISHER,
            ctx.aggregates.find((a) => a.name === s.aggName),
            undefined,
          )}`,
      )
    : [];
  const answersFailure = savepoint;
  const saveLines = [
    ...h.savesAtExit.flatMap((s) => [
      `        ${repoField(s.aggName)}.save(${boundLocal(renderCtx, s.name)});`,
      ...announcer.afterSave(s.name, "        "),
    ]),
    ...(answersFailure ? [] : drainLines),
    ...(hasEmit
      ? [
          `        for (var __event : __events) {`,
          `            StructuredLog.event(${javaLogEvent("eventDispatched")}, "event_type", __event.getClass().getSimpleName());`,
          `            ${EVENT_PUBLISHER}.publishEvent(__event);`,
          `        }`,
        ]
      : []),
  ];
  const eventsDecl = hasEmit
    ? [`        var __events = new java.util.ArrayList<${kernelPkg(basePkg)}.DomainEvent>();`]
    : [];
  const returnLines: string[] = [];
  const projRet = projectionReturnOf(h);
  // An expected-failure result (`T or E`): the wire union, and an error answer
  // marks the transaction rollback-only, discarding every write the command
  // made.
  const er = entryResult(h);
  if (er && h.returnType?.kind === "union") {
    returnLines.push(
      `        ${entryUnionJava(h.returnType)} handlerResult = null;`,
      ...entryResultJavaLines(
        er,
        h.returnType,
        (e) => renderJavaExpr(e, renderCtx),
        (n) => boundLocal(renderCtx, n),
        (u, tag) => {
          const pkg = renderCtx.unionPkgOf?.(u);
          return pkg ? `${pkg}.${u}_${tag}` : `${u}_${tag}`;
        },
        ctx,
        "        ",
        "handlerResult",
        undefined,
        repoField,
      ),
      `        if (${entryErrorTestJava(er, h.returnType, "handlerResult")}) {`,
      savepoint
        ? `            TxSavepoint.rollback(entityManager, __savepoint);`
        : `            org.springframework.transaction.interceptor.TransactionAspectSupport.currentTransactionStatus().setRollbackOnly();`,
      ...(answersFailure && drainLines.length > 0
        ? [`        } else {`, ...drainLines.map((l) => `    ${l}`)]
        : []),
      `        }`,
      `        return handlerResult;`,
    );
  } else if (h.returnValue && projRet) {
    // A projection return goes out as the projection's Response record, built
    // by the read service the read routes use.
    const value = renderJavaExpr(h.returnValue, renderCtx);
    const wire = `${JAVA_PROJECTION_READS_FIELD}.${javaProjectionWireMethod({ name: projRet.name })}`;
    returnLines.push(
      projRet.many
        ? `        return ${value}.stream().map(${wire.replace(".", "::")}).toList();`
        : `        return ${wire}(${value});`,
    );
  } else if (h.returnValue) {
    returnLines.push(`        return ${renderJavaExpr(h.returnValue, renderCtx)};`);
  }

  const retType = handlerResultJava(h, ctx);
  const params = [
    ...flat.map((p) => `${renderJavaType(p.type)} ${localOf(locals, p.name)}`),
    ...(patches ? ["java.util.Set<String> patched"] : []),
  ].join(", ");

  // The operation counter, injected only when the body raises it.
  const announced = [...bodyLines, ...saveLines];
  const usesMetrics = announced.some((l) => l.includes(`${HTTP_METRICS_FIELD}.`));
  // An audited write inserts its row through the audit repository, and on an
  // authed deployable names the principal as the row's actor.
  const audits = announced.some((l) => l.includes(`${AUDIT_RECORDS_FIELD}.save(`));
  const injectsAccessor = usesUser || (audits && !!actorFields);

  const fields = [
    ...repoAggs.map((a) => `    private final ${a}Repository ${repoField(a)};`),
    ...calledServices.reading.map((s) => `    private final ${s} ${DOMAIN_NAMES.java.stem(s)};`),
    ...(injectsAccessor ? ["    private final CurrentUserAccessor currentUserAccessor;"] : []),
    ...(audits ? [`    private final AuditRecordRepository ${AUDIT_RECORDS_FIELD};`] : []),
    ...(usesMetrics ? [`    private final HttpMetrics ${HTTP_METRICS_FIELD};`] : []),
    ...(hasEmit || publishes
      ? [`    private final ${APP_EVENT_PUBLISHER} ${EVENT_PUBLISHER};`]
      : []),
    ...(savepoint ? [`    private final ${ENTITY_MANAGER} entityManager;`] : []),
    ...[...historyAggs].map((a) => `    private final ${a}Service ${javaHistoryServiceField(a)};`),
    ...(readsInstances ? [`    private final ${instanceReads} ${JAVA_INSTANCE_READS_FIELD};`] : []),
    ...(readsProjections
      ? [`    private final ${javaProjectionReadsClass(ctx)} ${JAVA_PROJECTION_READS_FIELD};`]
      : []),
  ];
  const ctorParams = [
    ...repoAggs.map((a) => `${a}Repository ${repoField(a)}`),
    ...calledServices.reading.map((s) => `${s} ${DOMAIN_NAMES.java.stem(s)}`),
    ...(injectsAccessor ? ["CurrentUserAccessor currentUserAccessor"] : []),
    ...(audits ? [`AuditRecordRepository ${AUDIT_RECORDS_FIELD}`] : []),
    ...(usesMetrics ? [`HttpMetrics ${HTTP_METRICS_FIELD}`] : []),
    ...(hasEmit || publishes ? [`${APP_EVENT_PUBLISHER} ${EVENT_PUBLISHER}`] : []),
    ...(savepoint ? [`${ENTITY_MANAGER} entityManager`] : []),
    ...[...historyAggs].map((a) => `${a}Service ${javaHistoryServiceField(a)}`),
    ...(readsInstances ? [`${instanceReads} ${JAVA_INSTANCE_READS_FIELD}`] : []),
    ...(readsProjections
      ? [`${javaProjectionReadsClass(ctx)} ${JAVA_PROJECTION_READS_FIELD}`]
      : []),
  ].join(", ");
  const ctorAssigns = [
    ...repoAggs.map((a) => `        this.${repoField(a)} = ${repoField(a)};`),
    ...calledServices.reading.map(
      (s) => `        this.${DOMAIN_NAMES.java.stem(s)} = ${DOMAIN_NAMES.java.stem(s)};`,
    ),
    ...(injectsAccessor ? ["        this.currentUserAccessor = currentUserAccessor;"] : []),
    ...(audits ? [`        this.${AUDIT_RECORDS_FIELD} = ${AUDIT_RECORDS_FIELD};`] : []),
    ...(usesMetrics ? [`        this.${HTTP_METRICS_FIELD} = ${HTTP_METRICS_FIELD};`] : []),
    ...(hasEmit || publishes ? [`        this.${EVENT_PUBLISHER} = ${EVENT_PUBLISHER};`] : []),
    ...(savepoint ? [`        this.entityManager = entityManager;`] : []),
    ...[...historyAggs].map(
      (a) => `        this.${javaHistoryServiceField(a)} = ${javaHistoryServiceField(a)};`,
    ),
    ...(readsProjections
      ? [`        this.${JAVA_PROJECTION_READS_FIELD} = ${JAVA_PROJECTION_READS_FIELD};`]
      : []),
    ...(readsInstances
      ? [`        this.${JAVA_INSTANCE_READS_FIELD} = ${JAVA_INSTANCE_READS_FIELD};`]
      : []),
  ];
  const ctor =
    ctorAssigns.length > 0
      ? [`    public ${handlerName}(${ctorParams}) {`, ...ctorAssigns, `    }`, ``]
      : [];

  // Cross-package imports for each loaded aggregate + its repository interface.
  const aggImports = repoAggs.flatMap((a) => {
    const ePkg = entityPkgOf(a);
    const rPkg = repoPkgOf(a);
    return [
      ePkg !== appPkg ? `import ${ePkg}.${a};` : null,
      rPkg !== appPkg ? `import ${rPkg}.${a}Repository;` : null,
    ].filter((l): l is string => l !== null);
  });

  // StructuredLog is only referenced when the body renders an `emit` (the shared
  // spine logs event_dispatched there); a plain load/mutate/save handler leaves
  // it out so the import header stays tight.
  const usesCatalog = [...bodyLines, ...saveLines].some((l) => l.includes("StructuredLog"));

  // `<resourcesPkg>.*` — the wildcard the workflow leg uses, gated on the
  // RENDERED body actually naming a resource-client class so an unused import
  // can't reach the file.  A handler doing no resource I/O emits nothing here
  // and stays byte-identical.
  const bodyText = [...bodyLines, ...returnLines].join("\n");
  const resourceImport =
    resources && resources.pkg !== appPkg
      ? [...new Set(resources.classes.values())].some((cls) =>
          new RegExp(`\\b${cls}\\.`).test(bodyText),
        )
        ? `import ${resources.pkg}.*;`
        : null
      : null;

  // A command handler is one transaction (`bodyIsolation`); a
  // query handler reads in a read-only one.
  const tx = bodyIsolation(handlerScope(h, kind)).holdsTransaction
    ? "@Transactional"
    : "@Transactional(readOnly = true)";

  return lines(
    `package ${appPkg};`,
    ``,
    `import org.springframework.stereotype.Service;`,
    `import org.springframework.transaction.annotation.Transactional;`,
    ``,
    ...aggImports,
    // Domain-service classes named in the body — the READING beans this handler
    // injects and the PURE classes it calls statically.  Sorted and deduped, one
    // import per class (not a wildcard), matching the workflow emitter.
    ...(domainServicePkg && domainServicePkg !== appPkg
      ? [...calledServices.reading, ...calledServices.pure]
          .sort()
          .map((svc) => `import ${domainServicePkg}.${svc};`)
      : []),
    resourceImport,
    // An `AuditEntry[]` return names the history route's entry record.
    returnsAuditEntry(h) && javaAuditApiPkg(basePkg) !== appPkg
      ? `import ${javaAuditApiPkg(basePkg)}.AuditEntry;`
      : null,
    ...[...historyAggs]
      .filter((a) => servicePkgOf && servicePkgOf(a) !== appPkg)
      .sort()
      .map((a) => `import ${servicePkgOf!(a)}.${a}Service;`),
    injectsAccessor ? `import ${authPkg(basePkg)}.CurrentUserAccessor;` : null,
    ...(audits
      ? [
          `import ${configPkg(basePkg)}.RequestContext;`,
          `import ${platformPersistencePkg(basePkg)}.AuditRecord;`,
          `import ${platformPersistencePkg(basePkg)}.AuditRecordRepository;`,
          `import java.time.OffsetDateTime;`,
          `import java.util.UUID;`,
          `import tools.jackson.databind.node.NullNode;`,
          ...ctx.aggregates
            .filter((a) => announced.some((l) => l.includes(`${a.name}Response.from(`)))
            .map((a) => `import ${(responsePkgOf ?? entityPkgOf)(a.name)}.${a.name}Response;`),
        ]
      : []),
    savepoint ? `import ${configPkg(basePkg)}.TxSavepoint;` : null,
    `import ${kernelPkg(basePkg)}.*;`,
    projectTypesImport(basePkg),
    hasEmit ? projectTypesImport(basePkg) : null,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    usesCatalog ? `import ${configPkg(basePkg)}.StructuredLog;` : null,
    usesMetrics ? `import ${configPkg(basePkg)}.HttpMetrics;` : null,
    ``,
    `@Service`,
    tx,
    `public class ${handlerName} {`,
    ...fields,
    fields.length > 0 ? `` : null,
    ...ctor,
    `    public ${retType} handle(${params}) {`,
    ...(checksVersion
      ? [
          `        ${retType === "void" ? "" : "return "}handle(${[...flat.map((p) => localOf(locals, p.name)), ...(patches ? ["patched"] : []), "null"].join(", ")});`,
          `    }`,
          ``,
          `    public ${retType} handle(${[params, "Integer __expectedVersion"].filter((s) => s !== "").join(", ")}) {`,
        ]
      : []),
    usesUser ? `        var currentUser = currentUserAccessor.user();` : null,
    savepoint ? `        var __savepoint = TxSavepoint.open(entityManager);` : null,
    ...eventsDecl,
    ...bodyLines,
    ...saveLines,
    ...returnLines,
    `    }`,
    // The audit row's `actor` (RS-45): the principal in its declared `user`
    // shape, or null.
    ...(audits && actorFields
      ? [
          ``,
          `    private java.util.Map<String, Object> auditActor() {`,
          `        var user = currentUserAccessor.user();`,
          `        if (user == null) {`,
          `            return null;`,
          `        }`,
          `        var actor = new java.util.LinkedHashMap<String, Object>();`,
          ...actorFields.map(
            (f) => `        actor.put(${JSON.stringify(f)}, user.${DOMAIN_NAMES.java.prop(f)}());`,
          ),
          `        return actor;`,
          `    }`,
        ]
      : []),
    `}`,
    ``,
  );
}

/** Emit the `<Name>Handler` bean for every explicit handler in a context.
 *  Returns `[]` for a context that declares none. */
export function emitExplicitHandlers(
  ctx: EnrichedBoundedContextIR,
  basePkg: string,
  appPkg: string,
  entityPkgOf: (agg: string) => string,
  repoPkgOf: (agg: string) => string,
  /** Resource-client routing for handler bodies that issue a resource-op — the
   *  same `{classes, pkg}` pair the workflow emitter receives. */
  resources?: { classes: Map<string, string>; pkg: string },
  /** The generated `domainService` package (`pkgFor("domain-service")`), so a
   *  handler that calls one imports the class (domain-services.md rev. 4). */
  domainServicePkg?: string,
  /** The package each aggregate's `<Agg>Service` lands in. */
  servicePkgOf?: (agg: string) => string,
  /** The package each aggregate's `<Agg>Response` lands in. */
  responsePkgOf?: (agg: string) => string,
  /** The hosting deployable: the hand-written handler's plan reads it to decide
   *  whether the caller is on `ctx`. */
  hatchHost?: HatchHost,
  /** The handlers a workflow `send` reaches (`sentHandlerNames`). */
  sentHandlers: ReadonlySet<string> = new Set(),
  /** See `renderHandlerClass`. */
  actorFields?: readonly string[],
): { name: string; content: string }[] {
  const files: { name: string; content: string }[] = [];
  const pushHandler = (h: Handler, kind: "command" | "query"): void => {
    if (h.extern) {
      // Extern: the generated wrapper handler (`handlerHatch`), its port and
      // context value, and the scaffold-once impl.
      const hatch = handlerHatch(h, ctx, hatchHost)!;
      files.push({
        name: `${h.name}Port.java`,
        content: renderExternPort(h, hatch, basePkg, appPkg),
      });
      files.push({
        name: `${h.name}Handler.java`,
        content: renderHatchHandlerClass(
          h,
          hatch,
          ctx,
          basePkg,
          appPkg,
          handlerRenderCtx(h, ctx, resources?.classes),
        ),
      });
      files.push({
        name: `${javaHatchCtxName(h)}.java`,
        content: renderHatchCtx(h, hatch, appPkg),
      });
      files.push({
        name: `${javaHatchReposName(h)}.java`,
        content: renderHatchRepositories(h, hatch, appPkg),
      });
      const input = renderHatchInput(h, hatch, flatHandlerParams(h, ctx), basePkg, appPkg);
      if (input) files.push({ name: `${javaHatchRequestType(h, hatch)}.java`, content: input });
      files.push({
        name: `${h.name}HandlerImpl.java`,
        content: hatchStub(
          renderExternImpl(
            h,
            hatch,
            kind === "command" ? "commandHandler" : "queryHandler",
            basePkg,
            appPkg,
          ),
          `${ctx.name}.${h.name}`,
        ),
      });
      return;
    }
    // paged-run queryHandler: a dedicated bean over the synthesized paged FIND
    // (the generic `paged` carrier can't flow through the workflow spine).
    if (h.returnType && pagedReturn(h.returnType)) {
      files.push({
        name: `${h.name}Handler.java`,
        content: renderPagedRunHandlerClass(h, basePkg, appPkg, ctx, entityPkgOf, repoPkgOf),
      });
      return;
    }
    if (h.returnType?.kind === "union" && entryResult(h)) {
      for (const f of entryUnionFiles(h.returnType, ctx, appPkg, basePkg)) {
        if (!files.some((x) => x.name === f.name)) files.push(f);
      }
      const split = opUnionResponses(h.returnType.variants, ctx);
      for (const f of renderJavaUnionDocFiles(split, appPkg, basePkg)) {
        const name = `${f.name}.java`;
        if (!files.some((x) => x.name === name)) files.push({ name, content: f.content });
      }
    }
    files.push({
      name: `${h.name}Handler.java`,
      content: renderHandlerClass(
        h,
        kind,
        basePkg,
        appPkg,
        ctx,
        entityPkgOf,
        repoPkgOf,
        resources,
        domainServicePkg,
        servicePkgOf,
        responsePkgOf,
        sentHandlers.has(`${ctx.name}.${h.name}`),
        actorFields,
      ),
    });
  };
  for (const h of ctx.commandHandlers ?? []) pushHandler(h, "command");
  for (const h of ctx.queryHandlers ?? []) pushHandler(h, "query");
  files.push(...javaDispatchFiles(ctx, basePkg, appPkg, files));
  return files;
}

/** The handlers the workflow bodies of `contexts` send to, as
 *  `<context>.<handler>`. */
export function sentHandlerNames(
  contexts: readonly EnrichedBoundedContextIR[],
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const ctx of contexts)
    for (const wf of ctx.workflows) {
      for (const body of workflowBodies(wf))
        for (const st of body)
          walkWorkflowStmtsDeep(st, (n) => {
            if (n.kind !== "send") return;
            const target = contexts.find((c) => c.name === n.context);
            const routed = target && sentHandler(target, n.record);
            if (routed) out.add(`${n.context}.${routed.handler.name}`);
          });
    }
  return out;
}

/** The request a workflow `send` of `<context>.<record>` constructs: the
 *  record's one handler, the context's bus that runs it, and the type it
 *  answers.  Undefined for a record no handler catches, one a workflow
 *  `create` catches, or a `paged` handler (neither has a request record). */
export function sentRecordResolver(
  contexts: readonly EnrichedBoundedContextIR[],
): SentRecordResolver {
  return (context, record) => {
    const ctx = contexts.find((c) => c.name === context);
    const routed = ctx && sentHandler(ctx, record);
    const rec = routed && javaDispatchRecord(routed.handler, ctx);
    if (!ctx || !routed || !rec) return undefined;
    const bus = javaBusClass(ctx.name);
    return {
      record: rec.name,
      fields: rec.fields,
      bus,
      busField: DOMAIN_NAMES.java.stem(bus),
      result: handlerResultJava(routed.handler, ctx),
    };
  };
}

/** The handler a record is dispatched through on java (`dispatchedRecord`,
 *  the bus entry it catches), on a handler with a body and no `paged` carrier,
 *  with the record it takes.  A `T or E` handler's dispatch answers the same
 *  result the handler does. */
function javaDispatchRecord(h: Handler, ctx: EnrichedBoundedContextIR): PayloadIR | undefined {
  if (h.returnType && pagedReturn(h.returnType)) return undefined;
  const entry = dispatchedRecord(ctx, h.name);
  return entry ? ctx.payloads.find((p) => p.name === entry.record) : undefined;
}

/** Whether a rendered handler class takes the client's `If-Match` (the
 *  `handle(…, Integer __expectedVersion)` overload `handlerConcurrency` asks for). */
function handlerChecksVersion(
  handlerFiles: readonly { name: string; content: string }[],
  h: Handler,
): boolean {
  const content = handlerFiles.find((f) => f.name === `${h.name}Handler.java`)?.content;
  return !!content && /\n {4}public .+? handle\([^)]*Integer __expectedVersion\) \{/.test(content);
}

/** `<Ctx>MessageRouter.java` plus one Java record per dispatched request record:
 *  `router.dispatch(new ShipOrder(id, carrier))` runs the record's handler,
 *  which reads the caller from its own `CurrentUserAccessor`.  The route calls
 *  the same entry. */
function javaDispatchFiles(
  ctx: EnrichedBoundedContextIR,
  basePkg: string,
  appPkg: string,
  handlerFiles: readonly { name: string; content: string }[],
): { name: string; content: string }[] {
  const entries: { h: Handler; rec: PayloadIR; ret: string }[] = [];
  // The handlers' own imports name every type their signatures use, so the
  // records and the bean reuse them.
  const imported = new Set<string>([
    `import ${kernelPkg(basePkg)}.*;`,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
  ]);
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    const rec = javaDispatchRecord(h, ctx);
    const content = handlerFiles.find((f) => f.name === `${h.name}Handler.java`)?.content;
    const ret = content?.match(/ {4}public (.+?) handle\(/)?.[1];
    if (!rec || !content || !ret) continue;
    entries.push({ h, rec, ret });
    for (const l of content.split("\n")) {
      if (/^import [\w.*]+;$/.test(l) && !l.startsWith("import org.springframework.")) {
        imported.add(l);
      }
    }
  }
  if (entries.length === 0) return [];
  const imports = [...imported].sort();
  const request = javaRequestInterface(ctx);
  const records = entries.map(({ h, rec }) => ({
    name: `${rec.name}.java`,
    content: lines(
      `package ${appPkg};`,
      ``,
      ...imports,
      ``,
      ...(handlerMergePatchRecords(ctx, h).size > 0 && !h.extern
        ? [
            // The keys a merge patch (RS-47) carried; a caller that sends every
            // key (a workflow `send`) takes the constructor without them.
            `public record ${rec.name}(${[
              ...rec.fields.map(
                (f) => `${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)}`,
              ),
              "java.util.Set<String> patched",
            ].join(", ")}) implements ${request} {`,
            `    public ${rec.name}(${rec.fields
              .map((f) => `${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)}`)
              .join(", ")}) {`,
            `        this(${[...rec.fields.map((f) => DOMAIN_NAMES.java.binding(f.name)), "null"].join(", ")});`,
            `    }`,
            `}`,
          ]
        : [
            `public record ${rec.name}(${rec.fields
              .map((f) => `${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)}`)
              .join(", ")}) implements ${request} {}`,
          ]),
      ``,
    ),
  }));
  const cls = javaMessageRouterClass(ctx.name);
  const field = (h: Handler) => `${DOMAIN_NAMES.java.stem(h.name)}Handler`;
  const message = (h: Handler) =>
    (ctx.queryHandlers ?? []).some((q) => q === h) ? "query" : "command";
  const dispatcher = lines(
    `package ${appPkg};`,
    ``,
    `import org.springframework.stereotype.Service;`,
    ...imports,
    ``,
    `@Service`,
    `public class ${cls} {`,
    ...entries.map(({ h }) => `    private final ${h.name}Handler ${field(h)};`),
    ``,
    `    public ${cls}(${entries.map(({ h }) => `${h.name}Handler ${field(h)}`).join(", ")}) {`,
    ...entries.map(({ h }) => `        this.${field(h)} = ${field(h)};`),
    `    }`,
    ...entries.flatMap(({ h, rec, ret }) => {
      // A hand-written handler takes the record itself.
      const args = h.extern
        ? [message(h)]
        : [
            ...rec.fields.map((f) => `${message(h)}.${DOMAIN_NAMES.java.binding(f.name)}()`),
            ...(handlerMergePatchRecords(ctx, h).size > 0 ? [`${message(h)}.patched()`] : []),
          ];
      const call = `${field(h)}.handle(${args.join(", ")})`;
      const versioned = handlerChecksVersion(handlerFiles, h);
      const versionedCall = `${field(h)}.handle(${[...args, "__expectedVersion"].join(", ")})`;
      return [
        ``,
        `    public ${ret} dispatch(${rec.name} ${message(h)}) {`,
        ret === "void" ? `        ${call};` : `        return ${call};`,
        `    }`,
        ...(versioned
          ? [
              ``,
              `    public ${ret} dispatch(${rec.name} ${message(h)}, Integer __expectedVersion) {`,
              ret === "void" ? `        ${versionedCall};` : `        return ${versionedCall};`,
              `    }`,
            ]
          : []),
      ];
    }),
    `}`,
    ``,
  );
  const requestFile = lines(
    `package ${appPkg};`,
    ``,
    `public sealed interface ${request} permits ${entries.map(({ rec }) => rec.name).join(", ")} {}`,
    ``,
  );
  const busCls = javaBusClass(ctx.name);
  const bus = lines(
    `package ${appPkg};`,
    ``,
    `import org.springframework.stereotype.Service;`,
    ...imports,
    ``,
    `@Service`,
    `public class ${busCls} {`,
    `    private final ${cls} router;`,
    ``,
    `    public ${busCls}(${cls} router) {`,
    `        this.router = router;`,
    `    }`,
    ...entries.flatMap(({ rec, ret }) => {
      const call = `router.dispatch(request)`;
      return [
        ``,
        `    public ${ret} send(${rec.name} request) {`,
        ret === "void" ? `        ${call};` : `        return ${call};`,
        `    }`,
      ];
    }),
    ``,
    `    public Object send(${request} request) {`,
    `        return switch (request) {`,
    ...entries.map(({ h, rec, ret }) => {
      const call = `router.dispatch(${message(h)})`;
      return ret === "void"
        ? `            case ${rec.name} ${message(h)} -> { ${call}; yield null; }`
        : `            case ${rec.name} ${message(h)} -> ${call};`;
    }),
    `        };`,
    `    }`,
    `}`,
    ``,
  );
  return [
    ...records,
    { name: `${request}.java`, content: requestFile },
    { name: `${cls}.java`, content: dispatcher },
    { name: `${busCls}.java`, content: bus },
  ];
}

/** `<Ctx>Request`, the sealed interface every request record of a context
 *  implements: a `switch` over it is exhaustive or it does not compile.  A
 *  workflow or value object whose own `<Name>Request` record shares the spelling
 *  (compared case-insensitively, as a build on a case-insensitive filesystem
 *  does) takes the name, and the interface becomes `<Ctx>DispatchRequest`. */
function javaRequestInterface(
  ctx: Pick<EnrichedBoundedContextIR, "name" | "workflows" | "valueObjects">,
): string {
  const base = `${DOMAIN_NAMES.java.type(ctx.name)}Request`;
  const taken = new Set(
    [
      ...ctx.workflows.map((w) => `${DOMAIN_NAMES.java.type(w.name)}Request`),
      ...ctx.valueObjects.map((v) => `${v.name}Request`),
    ].map((n) => n.toLowerCase()),
  );
  return taken.has(base.toLowerCase())
    ? `${DOMAIN_NAMES.java.type(ctx.name)}DispatchRequest`
    : base;
}

/** `<Ctx>Bus`, the typed bus over `<Ctx>MessageRouter`. */
function javaBusClass(context: string): string {
  return `${DOMAIN_NAMES.java.type(context)}Bus`;
}

/** `<Ctx>MessageRouter`, the bean a context's request records are dispatched through. */
function javaMessageRouterClass(context: string): string {
  return `${DOMAIN_NAMES.java.type(context)}MessageRouter`;
}

const HTTP_ANNOT: Record<string, string> = {
  GET: "GetMapping",
  POST: "PostMapping",
  PUT: "PutMapping",
  PATCH: "PatchMapping",
  DELETE: "DeleteMapping",
};

/** Whether a bound param's Java type names a domain enum (bare or optional). */
function isEnumType(t: TypeIR): boolean {
  return t.kind === "enum" || (t.kind === "optional" && t.inner.kind === "enum");
}

/** The wire-typed `@PathVariable` declaration + the domain-coerced call
 *  argument for a PATH-bound handler param: id → `UUID`/`long`/`String` path
 *  param wrapped in `new <Agg>Id(...)`; scalar → the rendered domain type
 *  verbatim.  Body params take a separate `@RequestBody` record path below. */
function wireActionParam(
  p: ParamIR,
  /** The Java parameter name: `jid(p.name)`, or a `javaLocals` collision
   *  rename of it.  Whenever it differs from `p.name` (a reserved word, a
   *  collision) the URI-template variable is named explicitly, since Spring
   *  derives it from the parameter name. */
  local: string = DOMAIN_NAMES.java.binding(p.name),
): { actionParam: string; callArg: string } {
  const t = p.type;
  const annot = local !== p.name ? `@PathVariable("${p.name}")` : "@PathVariable";
  if (t.kind === "id") {
    const wire = javaIdValueType();
    return {
      actionParam: `${annot} ${wire} ${local}`,
      callArg: `new ${javaIdRef(t.targetName)}(${local})`,
    };
  }
  return { actionParam: `${annot} ${renderJavaType(t)} ${local}`, callArg: local };
}

/** The `@RequestParam` sibling of `wireActionParam` for a NON-path criterion
 *  param of a paged-run queryHandler: an id → wire type coerced with
 *  `new <Agg>Id(...)`; a scalar → the rendered domain type verbatim. */
function wireQueryParam(
  p: ParamIR,
  /** As `wireActionParam`: a mangled / collision-moved name keeps its query key. */
  local: string = DOMAIN_NAMES.java.binding(p.name),
): { actionParam: string; callArg: string } {
  const t = p.type;
  const annot = local !== p.name ? `@RequestParam("${p.name}")` : "@RequestParam";
  if (t.kind === "id") {
    const wire = javaIdValueType();
    return {
      actionParam: `${annot} ${wire} ${local}`,
      callArg: `new ${javaIdRef(t.targetName)}(${local})`,
    };
  }
  return { actionParam: `${annot} ${renderJavaType(t)} ${local}`, callArg: local };
}

/** Emit the `@GetMapping` action for a paged-run queryHandler route.  Path-bound
 *  params stay `@PathVariable` (coerced); the rest ride the query string as
 *  `@RequestParam`, joined by page/pageSize/sort/dir controls (defaulted).  The
 *  action calls the handler bean (→ domain `Paged<Agg>`) and returns the
 *  `Paged<Agg>Response` envelope with items projected via `<Agg>Response::from`. */
function emitPagedRunAction(
  r: RouteIR,
  routePath: string,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  field: string,
  responsePkgOf: (agg: string) => string,
  responsePkgs: Set<string>,
): string[] {
  const run = pagedRunStmt(h, ctx);
  const agg = run.aggName;
  responsePkgs.add(responsePkgOf(agg));
  // A masked aggregate redacts its paged items fail-closed (authorization.md §5).
  const runAgg = ctx.aggregates.find((a) => a.name === agg);
  const runFrom = runAgg && aggregateWireMasked(runAgg) ? "fromMasked" : "from";
  // Each wire slot is one action parameter: a flat param, or a field of a
  // `query` record param (the handler bean takes the record flattened, so the
  // fields are passed through in slot order).  Path tokens stay `@PathVariable`;
  // every other slot rides the query string beside the paging controls.
  const slots = routedParamBindings(r, h, ctx).flatMap((b) => b.slots);
  // The slots share the action with the paging controls, the `result` local
  // and the injected handler field — a name colliding with one is moved (its
  // wire key named explicitly).
  const locals = javaLocals(
    slots.map((s) => s.name),
    new Set(["page", "pageSize", "sort", "dir", "result", field]),
  );
  const bind = slots.map((s) => {
    const p: ParamIR = { name: s.name, type: s.type };
    const local = localOf(locals, s.name);
    return s.source === "path" ? wireActionParam(p, local) : wireQueryParam(p, local);
  });
  const actionParams = [
    ...bind.map((b) => b.actionParam),
    ...javaPagedQueryParams(pagedRunSortDefault(h, ctx)),
  ].join(", ");
  const callArgs = [...bind.map((b) => b.callArg), "page", "pageSize", "sort", "dir"].join(", ");
  return [
    `    @GetMapping("${routePath}")`,
    `    public ResponseEntity<?> ${DOMAIN_NAMES.java.stem(h.name)}(${actionParams}) {`,
    `        var result = ${field}.handle(${callArgs});`,
    `        return ResponseEntity.ok(new Paged<>(result.items().stream().map(${agg}Response::${runFrom}).toList(),`,
    `            result.page(), result.pageSize(), result.total(), result.totalPages()));`,
    `    }`,
    ``,
  ];
}

/** The wire-shape projection of a handler's return value (the Java sibling
 *  of .NET's).  An entity return (aggregate or part) is projected to its
 *  `<Agg>Response` — the SAME static factory the auto-derived read endpoints use
 *  (`emit/wire.ts` domainToWire; `service.ts` `<Agg>Response::from`) — so the
 *  route serialises the wire contract, not the raw JPA entity.  Id / VO returns
 *  serialise as-is (`result`); a plain `decimal` narrows (see below).  Records
 *  the owning aggregate's response DTO package into `responsePkgs` so the
 *  controller header can import it. */
function projectReturn(
  retType: TypeIR,
  ctx: EnrichedBoundedContextIR,
  responsePkgOf: (agg: string) => string,
  responsePkgs: Set<string>,
): string {
  const info = wireTypeInfo(retType, "response");
  // A plain `decimal` narrows to the response wire's `double` (RS-24)
  // — an explicit handler returning `decimal` is the same response
  // direction as an aggregate read, so it cannot ship the domain BigDecimal's
  // full `MathContext.DECIMAL128` precision where the REST DTO ships a double.
  // `domainToWire` carries the optional / `decimal[]` arms.
  //
  // The same holds for the other scalar wire forms: an `<Agg> id` return is a
  // domain id RECORD, which Jackson serialises as `{"value": "…"}` where every
  // other backend answers the bare id string; `money` / `datetime` likewise ship
  // their canonical wire spelling only through `domainToWire`.  Found by the
  // `handler-aggregate-ops` corpus fixture (M-T9.42 slice 2) — the per-backend
  // string test pinned `ResponseEntity.ok(result)` and passed.
  if (info.refKind === "primitive" || info.refKind === "id") {
    return domainToWire(retType, "result");
  }
  if (info.refKind !== "entity") return "result";
  const owning =
    ctx.aggregates.find((a) => a.name === info.base) ??
    ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base));
  if (!owning) return "result";
  responsePkgs.add(responsePkgOf(owning.name));
  // A `mask unless` aggregate redacts its response fields fail-closed
  // (authorization.md §5) — a handler returning such an aggregate projects
  // through the redacting `fromMasked` mapper — including one masked only on a
  // contained part, whose `fromMasked` the root's maps the containment through.
  const projectedAgg = ctx.aggregates.find((a) => a.name === info.base);
  const masked = projectedAgg ? aggregateWireMasked(projectedAgg) : false;
  const from = masked ? "fromMasked" : "from";
  if (retType.kind === "entity") return `${info.base}Response.${from}(result)`;
  // A bare (non-optional) entity gets the clean factory call; optional /
  // collection returns defer to the shared wire helper, which null-guards and
  // maps elements via `<Ent>Response::from`.  A masked aggregate reproduces that
  // shape with `fromMasked` (the wire helper is mask-blind).
  if (masked) {
    if (retType.kind === "array") {
      return `result.stream().map(${info.base}Response::fromMasked).toList()`;
    }
    if (retType.kind === "optional") {
      return `result == null ? null : ${info.base}Response.fromMasked(result)`;
    }
  }
  return domainToWire(retType, "result");
}

/** The OpenAPI metadata of one explicit route (openapi-docs.ts).  The action
 *  answers `ResponseEntity<?>`, so springdoc infers no body: a single entity
 *  return names its `<Agg>Response`, an entity collection an array of it, an
 *  expected-failure union (`T or E`) its split, and a void command 204. */
function explicitRouteDoc(
  api: Pick<ApiIR, "routeStatuses">,
  r: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  retType: TypeIR | undefined,
  basePkg: string,
  appPkg: string,
  responsePkgOf: (agg: string) => string,
): string[] {
  const errors = routedErrorStatuses(r, h, ctx);
  const split =
    !h.extern && h.returnType?.kind === "union" && entryResult(h)
      ? opUnionResponses(h.returnType.variants, ctx)
      : undefined;
  if (split) {
    return javaRouteDocAnnotations(basePkg, {
      success: { status: 200, schemaClass: `${appPkg}.${unionSuccessClass(split)}` },
      errors: [...errors, ...split.errorStatuses.map((e) => e.status)],
      errorExtensions: unionErrorExtensions(split, appPkg),
    });
  }
  if (!retType) return javaRouteDocAnnotations(basePkg, { success: { status: 204 }, errors });
  const ok = routeSuccess(api, r, h);
  const created = ok.body === "id-object" ? { status: ok.status, aggregate: ok.idOf! } : undefined;
  if (created) {
    return javaRouteDocAnnotations(basePkg, {
      success: {
        status: created.status,
        schemaClass: `${responsePkgOf(created.aggregate)}.Create${created.aggregate}Response`,
      },
      errors,
    });
  }
  const success: JavaRouteDoc["success"] = { status: 200 };
  if (!h.extern) {
    const info = wireTypeInfo(retType, "response");
    const owning =
      info.refKind === "entity"
        ? (ctx.aggregates.find((a) => a.name === info.base) ??
          ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base)))
        : undefined;
    if (owning) {
      const cls = `${responsePkgOf(owning.name)}.${info.base}Response`;
      if (info.isCollection) success.arrayOf = cls;
      else success.schemaClass = cls;
    }
  }
  return javaRouteDocAnnotations(basePkg, { success, errors });
}

/** Emit one `@RestController` per api whose route list is non-empty: each
 *  `route` becomes an action that coerces its (wire-typed) path params into the
 *  target handler's domain params and calls the handler bean directly.  Returns
 *  null when the api binds no resolvable route.
 *
 *  Each `@*Mapping` carries the FULL path including `API_BASE_PATH`
 *  (`explicitRoutePath`, `_api/explicit-route-mount.ts`).  A slot shared with
 *  the auto-derived surface is this controller's alone: the derived controller
 *  yields it, so Spring never sees two handlers on one mapping. */
export function emitExplicitRouteController(
  api: Pick<ApiIR, "name" | "routeStatuses">,
  routes: readonly RouteIR[],
  contexts: readonly EnrichedBoundedContextIR[],
  basePkg: string,
  /** The application package of a hosted context (its handler beans). */
  appPkgOf: (context: string) => string,
  responsePkgOf: (agg: string) => string,
): { name: string; content: string } | null {
  if (routes.length === 0) return null;
  const appPkgs = new Set<string>();
  const byName = new Map(contexts.map((c) => [c.name, c]));
  // Response DTO packages an entity-returning route projects into (C2) — each
  // wildcard-imported so the `<Agg>Response.from(...)` projection resolves.
  const responsePkgs = new Set<string>();
  // handlerName → field name, in first-seen order (deduped across routes that
  // target the same handler).
  const injected = new Map<string, string>();
  const actions: string[] = [];
  // The derived requests' validators the actions' `@Valid` runs, by request type.
  const binders = new Map<string, string>();
  // Package-private `<Handler>Body` records for routes with body params — one
  // record per route that has any non-path-bound param.
  const bodyRecords: string[] = [];
  // Set when any route is a paged-run queryHandler — pulls the `Paged<>`
  // envelope type into the controller header.
  let usesPaged = false;
  // Set when any route returns a bare `String` and so needs the ObjectMapper
  // (see the serialisation note below).  Injected AFTER the route loop so every
  // existing controller keeps its field/ctor-param order.
  let usesJsonString = false;
  // Set when any route binds an enum-typed path / query param — the action
  // signature names the domain enum, so the header imports its package.
  let usesEnumParam = false;
  // Set when a route answers a `T?` miss as the find-absence 404 — the action
  // throws `AggregateNotFoundException`, so the header imports it.
  let usesNotFound = false;
  // Set when a request converts a `money` / `datetime` / `date` field through
  // the guarded parse, so the header imports its `WireFormatException`.
  let usesWireParse = false;
  for (const r of routes) {
    const resolved = resolveRoute(r, byName);
    if (!resolved) continue;
    const ctx = resolved.context;
    const appPkg = appPkgOf(ctx.name);
    appPkgs.add(appPkg);
    const { routed } = resolved;
    const cmd = routed.kind === "command" ? routed.handler : undefined;
    const qry = routed.kind === "query" ? routed.handler : undefined;
    const h = routed.handler;
    const handlerName = `${h.name}Handler`;
    // A record-dispatched handler is called through its context's
    // `<Ctx>MessageRouter` bean, the record built from the bound fields.
    const dispatched = javaDispatchRecord(h, ctx);
    const field = dispatched
      ? DOMAIN_NAMES.java.stem(javaMessageRouterClass(ctx.name))
      : DOMAIN_NAMES.java.stem(handlerName);
    injected.set(dispatched ? javaMessageRouterClass(ctx.name) : handlerName, field);

    // paged-run queryHandler: a GET whose criterion params ride the query
    // string alongside page/pageSize/sort/dir; calls the handler bean (→ domain
    // `Paged<Agg>`) and returns the wire-projected `Paged<Agg>Response`.
    if (h.returnType && pagedReturn(h.returnType)) {
      usesPaged = true;
      if (flatHandlerParams(h, ctx).some((p) => isEnumType(p.type))) usesEnumParam = true;
      const paged = emitPagedRunAction(
        r,
        explicitRoutePath(r),
        h,
        ctx,
        field,
        responsePkgOf,
        responsePkgs,
      );
      actions.push(
        paged[0]!,
        ...javaRouteDocAnnotations(basePkg, {
          success: { status: 200 },
          errors: routedErrorStatuses(r, h, ctx),
        }),
        ...paged.slice(1),
      );
      continue;
    }

    // Split params: those bound by a `{token}` in the route path stay
    // `@PathVariable`s; the rest collect into one `@RequestBody` record.  A bare
    // complex `@PathVariable Money` param would be unbindable — Spring can't
    // materialise a value object from a URL segment that isn't even in the path.
    // A `command`/`query` record param FLATTENS into its request fields (the
    // body record + call args carry the flat fields, identical to a
    // hand-written flat-param form), an extern handler included (its impl
    // receives the request built from the same fields).  Then split on the
    // route `{token}`s.
    // On a bodyless method (GET / DELETE) the unbound params ride the query
    // string instead (`routedParamSource`), each a `@RequestParam`.
    const effParams = flatHandlerParams(h, ctx);
    const source = (p: ParamIR) => routedParamSource(p.name, r, false);
    const pathParams = effParams.filter((p) => source(p) !== "body");
    const bodyParams = effParams.filter((p) => source(p) === "body");
    if (pathParams.some((p) => isEnumType(p.type))) usesEnumParam = true;
    // The path params are the action's own parameters, next to the
    // `@RequestBody … body` record, the `result` local, the injected handler
    // field the action dereferences and the static `JSON` mapper — a token
    // named like one of those redeclared or shadowed it.  Only a colliding name
    // moves (`@PathVariable("result") UUID result_`); the body record and the
    // URI template keep the `.ddd` spelling.
    const retType = normalizeHandlerReturn(qry ? qry.returnType : cmd?.returnType, ctx);
    const isBareString = !!retType && renderJavaType(retType) === "String";
    const pathLocals = javaLocals(
      pathParams.map((p) => p.name),
      new Set([
        field,
        ...(bodyParams.length > 0 ? ["body"] : []),
        ...(retType ? ["result"] : []),
        ...(isBareString ? ["JSON"] : []),
      ]),
    );
    const pathArg = new Map(
      pathParams.map((p) => [
        p.name,
        (source(p) === "path" ? wireActionParam : wireQueryParam)(p, localOf(pathLocals, p.name)),
      ]),
    );

    const actionParamParts = pathParams.map((p) => pathArg.get(p.name)!.actionParam);
    // The derived request this route carries (`routedRequestSlot`) binds the
    // derived controller's own request DTO and runs its validator, so the body
    // is judged — its NUL refusal, its rules, its merge patch — as the derived
    // route's is.  Two kinds of field stay on the inline body: a create field
    // with a server-sourced default (it needs the principal this controller
    // does not bind) and a value object (its `to<Vo>` mapper is the service's).
    const request = routedRequestSlot(ctx, r, h);
    const slotAgg = request && ctx.aggregates.find((a) => a.name === request.slot.aggregate.name);
    const es = slotAgg?.persistedAs === "eventLog";
    const requestFields =
      request && slotAgg
        ? request.slot.kind === "create"
          ? es
            ? slotAgg.creates![0]!.params
            : createInputFields(slotAgg)
          : request.slot.operation!.params
        : [];
    const named =
      !!request &&
      !!slotAgg &&
      !requestFields.some((f) => bearsValueObject(f.type)) &&
      !(
        request.slot.kind === "create" &&
        !es &&
        createInputFields(slotAgg).some((f) => f.default && isServerSourcedDefault(f.default))
      );
    const requestArgs = new Map<string, string>();
    if (request && slotAgg && named) {
      const { slot } = request;
      const dto =
        slot.kind === "create"
          ? `Create${slotAgg.name}Request`
          : `${DOMAIN_NAMES.java.type(operationNameOf(ctx.payloads, slotAgg, slot.operation!.name))}Request`;
      if (slot.kind === "create") {
        const fields = es ? slotAgg.creates![0]!.params : createInputFields(slotAgg);
        for (const f of fields) requestArgs.set(f.name, createFieldValue(f, "body", es));
      } else {
        for (const p of slot.operation!.params) {
          requestArgs.set(p.name, operationParamValue(slot.operation!, p, "body"));
        }
      }
      if (requestFields.some((f) => wireToDomainGuards(f.type))) usesWireParse = true;
      responsePkgs.add(responsePkgOf(slotAgg.name));
      for (const v of javaCommandValidatorNames(slotAgg, valueObjectPool(ctx), ctx.payloads)) {
        if (v.requestType === dto) binders.set(v.requestType, v.className);
      }
      actionParamParts.push(`@${javaRef("jakarta.validation", "Valid")} @RequestBody ${dto} body`);
    } else if (bodyParams.length > 0) {
      const bodyRecName = `${h.name}Body`;
      const fields = bodyParams
        // A reserved-word name mangles (`case_`) and keeps its wire key.  A
        // required member is `@NotNull`, so a body that leaves it out answers
        // the shared 422 at `/<name>` before the handler loads anything — the
        // order every other backend validates in.  A Java primitive can never
        // be null (Jackson refuses a missing one), so it carries no mark.
        .map((p) => {
          const javaType = renderJavaType(p.type);
          const required = p.type.kind !== "optional" && !JAVA_PRIMITIVES.has(javaType);
          return `${isMangled(p.name) ? `@${JSON_PROPERTY}("${p.name}") ` : ""}${required ? `@${javaRef("jakarta.validation.constraints", "NotNull")} ` : ""}${javaType} ${DOMAIN_NAMES.java.prop(p.name)}`;
        })
        .join(", ");
      bodyRecords.push(`record ${bodyRecName}(${fields}) {}`);
      actionParamParts.push(
        `@${javaRef("jakarta.validation", "Valid")} @RequestBody ${bodyRecName} body`,
      );
    }
    // The route reads `If-Match` where its handler compares the loaded version
    // (`routeConcurrency`), and hands the parsed tag to the handler.
    const ifMatch = !h.extern && !!routeConcurrency(r, ctx, h)?.readsIfMatch;
    if (ifMatch) {
      actionParamParts.push(
        `@${javaRef("io.swagger.v3.oas.annotations", "Parameter")}(hidden = true) @RequestHeader(value = "If-Match", required = false) String ifMatch`,
      );
    }
    const actionParams = actionParamParts.join(", ");
    // Handler call args keep declared (flattened) param order: path params
    // coerce from the route token, body params read off `body.<name>()` (record
    // accessor).
    const handleArgList = effParams.map(
      (p) =>
        pathArg.get(p.name)?.callArg ??
        requestArgs.get(p.name) ??
        `body.${DOMAIN_NAMES.java.prop(p.name)}()`,
    );
    // A handler that applies a merge patch reads the keys the body carried
    // (null: every key was sent).
    if (handlerMergePatchRecords(ctx, h).size > 0) {
      handleArgList.push(named && request?.patched ? "body.keys()" : "null");
    }
    const handleArgs = handleArgList.join(", ");
    const versionArg = ifMatch ? ", IfMatch.expectedVersion(ifMatch)" : "";
    const callArgs = dispatched
      ? `new ${dispatched.name}(${handleArgs})${versionArg}`
      : h.extern
        ? `new ${javaHatchRequestType(h, handlerHatch(h, ctx, undefined)!)}(${handleArgs})`
        : `${handleArgs}${versionArg}`;
    const handle = dispatched ? "dispatch" : "handle";
    // A query always returns; a command returns only with an explicit type.  A
    // scaffolded read declares `<Agg>Response` — normalise to the entity the
    // handler actually returns so the boundary projection fires on it
    // (`retType`, computed with the path-param locals above).
    const annot = HTTP_ANNOT[r.method] ?? "GetMapping";
    // A bare `String` return has to be SERIALISED to JSON by hand.
    // Spring selects its converter by the body's RUNTIME type, and
    // `StringHttpMessageConverter` claims a String for `text/plain` ahead of
    // Jackson — so the route would answer `text/plain: hi` where every other backend
    // answers `application/json: "hi"` (measured with `curl -D-` on a booted app;
    // the .NET sibling of this defect is `StringOutputFormatter`).
    //
    // THREE shapes were tried on the booted app before this one, and each failure
    // is worth recording because the next reader will reach for them too:
    //   * `produces = APPLICATION_JSON` — no help.  `StringHttpMessageConverter`
    //     supports every media type, so it still wrote the raw, unquoted `hi`,
    //     now mislabelled as JSON.
    //   * a `TextNode` body — serialised as a POJO, i.e. the bean introspection
    //     of every `isArray`/`isNull`/… getter, ~20 boolean fields.
    //   * an injected Jackson-2 `ObjectMapper` — compiles (springdoc drags
    //     swagger-core's Jackson 2 onto the classpath) and then fails at STARTUP
    //     with "required a bean of type ... ObjectMapper that could not be
    //     found", because Spring Boot 4 ships Jackson 3 and its bean is a
    //     `tools.jackson` type.  `jackson3-packages.test.ts` is the gate that
    //     keeps that spelling out of these emitters — including out of comments.
    // Pre-serialising with a `tools.jackson` mapper and setting the content type
    // explicitly is what actually answers `"hi"`: the body is already JSON text,
    // so `StringHttpMessageConverter` writing it raw is exactly right, and
    // Jackson does the quoting and escaping.
    //
    // Every other type (int, bool, BigDecimal, a response DTO) already routes to
    // Jackson, which is why only this arm needs it.
    if (isBareString) usesJsonString = true;
    // A result of type `X id` answers `{ "id": … }` at the route's status
    // through the aggregate's `Create<Agg>Response`; the inner handler bean
    // still returns the bare id.
    const ok = routeSuccess(api, r, h);
    const created =
      ok.body === "id-object" ? { status: ok.status, aggregate: ok.idOf! } : undefined;
    const createdResponse = created ? `Create${created.aggregate}Response` : "";
    if (created) responsePkgs.add(responsePkgOf(created.aggregate));
    // A `T?` entity return answers its miss as the find-absence 404.
    const absentIs404 = routedAbsenceAnswers404(h, ctx);
    if (absentIs404) usesNotFound = true;
    const absentGuard = absentIs404
      ? [`        if (result == null) throw ${JAVA_FIND_ABSENCE_THROW};`]
      : [];
    const hEr = h.extern ? undefined : entryResult(h);
    const unionName = h.returnType?.kind === "union" ? entryUnionJava(h.returnType) : "";
    const callLines =
      hEr && h.returnType?.kind === "union"
        ? [
            `        var result = ${field}.${handle}(${callArgs});`,
            // The union's arm classes are spelled with their package: the
            // response package of an entity route imported on demand declares
            // a same-named copy, which would leave the bare name ambiguous.
            ...entryControllerJava(hEr, h.returnType, ctx, "result", "        ", {
              problemDetail: javaRef("org.springframework.http", "ProblemDetail"),
              uri: javaRef("java.net", "URI"),
              mediaType: javaRef("org.springframework.http", "MediaType"),
              responseEntity: "ResponseEntity",
            }).map((l) =>
              l.replace(`instanceof ${unionName}_`, `instanceof ${appPkg}.${unionName}_`),
            ),
          ]
        : retType
          ? isBareString
            ? [
                `        var result = ${field}.${handle}(${callArgs});`,
                ...absentGuard,
                `        return ResponseEntity.ok().contentType(${javaRef("org.springframework.http", "MediaType")}.APPLICATION_JSON)`,
                `            .body(JSON.writeValueAsString(${projectReturn(retType, ctx, responsePkgOf, responsePkgs)}));`,
              ]
            : created
              ? [
                  `        var result = ${field}.${handle}(${callArgs});`,
                  `        return ResponseEntity.status(${created.status}).body(new ${createdResponse}(${domainToWire(retType, "result")}));`,
                ]
              : [
                  `        var result = ${field}.${handle}(${callArgs});`,
                  ...absentGuard,
                  `        return ResponseEntity.ok(${projectReturn(retType, ctx, responsePkgOf, responsePkgs)});`,
                ]
          : [
              `        ${field}.${handle}(${callArgs});`,
              `        return ResponseEntity.noContent().build();`,
            ];
    actions.push(
      `    @${annot}("${explicitRoutePath(r)}")`,
      ...explicitRouteDoc(api, r, h, ctx, retType, basePkg, appPkg, responsePkgOf),
      `    public ResponseEntity<?> ${DOMAIN_NAMES.java.stem(h.name)}(${actionParams}) {`,
      ...callLines,
      `    }`,
      ``,
    );
  }
  if (injected.size === 0) return null;
  while (actions[actions.length - 1] === "") actions.pop();

  const className = `${api.name}RoutesController`;
  const fields = [...injected].map(([type, field]) => `    private final ${type} ${field};`);
  const ctorParams = [...injected].map(([type, field]) => `${type} ${field}`).join(", ");
  const ctorAssigns = [...injected].map(([, field]) => `        this.${field} = ${field};`);
  return {
    name: `${className}.java`,
    content: lines(
      `package ${apiPkg(basePkg, api.name)};`,
      ``,
      `import org.springframework.http.ResponseEntity;`,
      `import org.springframework.web.bind.annotation.*;`,
      ``,
      ...[...appPkgs].sort().map((p) => `import ${p}.*;`),
      // Wildcard-import each entity-returning route's response DTO package so the
      // `<Agg>Response.from(result)` projection (C2) resolves — plus any nested
      // `<Part>Response` factories the collection/optional projection references.
      ...[...responsePkgs]
        .filter((p) => !appPkgs.has(p))
        .sort()
        .map((p) => `import ${p}.*;`),
      projectTypesImport(basePkg),
      // Paged-run queryHandler routes return the `Paged<>` envelope.
      usesPaged ? `import ${kernelPkg(basePkg)}.Paged;` : null,
      usesWireParse ? `import ${kernelPkg(basePkg)}.WireFormatException;` : null,
      usesNotFound ? `import ${kernelPkg(basePkg)}.AggregateNotFoundException;` : null,
      // Body records reference domain value objects / enums by their wildcard
      // packages (Money, etc.), and an enum path / query param names its enum
      // in the action signature; each is pulled in only when used, so a header
      // with neither stays byte-identical to the path-only emitter.
      bodyRecords.length > 0 || usesEnumParam ? projectTypesImport(basePkg) : null,
      bodyRecords.length > 0 ? projectTypesImport(basePkg) : null,
      ``,
      `@RestController`,
      `public class ${className} {`,
      // Built statically rather than injected, the same shape the event-sourced
      // workflow emitter already uses (`emit/workflow-eventsourced.ts`): Spring
      // Boot 4 ships Jackson 3, whose bean is a `tools.jackson` type, and a bare
      // String serialises identically under any configuration — so a mapper of
      // our own carries no risk and needs no bean lookup.  Jackson 3's
      // `JacksonException` is unchecked, so the action signature stays clean.
      usesJsonString
        ? `    private static final ${JSON_MAPPER} JSON = ${JSON_MAPPER}.builder().findAndAddModules().build();\n`
        : null,
      ...fields,
      ``,
      `    public ${className}(${ctorParams}) {`,
      ...ctorAssigns,
      `    }`,
      ``,
      ...(binders.size > 0
        ? [
            `    @InitBinder`,
            `    void initBinder(${javaRef("org.springframework.web.bind", "WebDataBinder")} binder) {`,
            `        var target = binder.getTarget();`,
            ...[...binders].map(
              ([requestType, className]) =>
                `        if (target instanceof ${requestType}) binder.addValidators(new ${className}());`,
            ),
            `    }`,
            ``,
          ]
        : []),
      ...actions,
      `}`,
      ``,
      // Package-private request-body records, co-located with the controller
      // (the .NET B1 precedent puts them in the controller file too; Java's
      // one-public-type-per-file rule forces package-private).
      ...(bodyRecords.length > 0 ? ["", ...bodyRecords, ""] : []),
    ),
  };
}

/** Whether a request field is, or holds, a value object. */
function bearsValueObject(t: TypeIR): boolean {
  switch (t.kind) {
    case "valueobject":
      return true;
    case "array":
      return bearsValueObject(t.element);
    case "optional":
      return bearsValueObject(t.inner);
    default:
      return false;
  }
}

/** Whether a handler's declared return names the built-in `AuditEntry`. */
function returnsAuditEntry(h: Handler): boolean {
  const rt = h.returnType;
  return (
    rt?.kind === "array" && rt.element.kind === "primitive" && rt.element.name === "AuditEntry"
  );
}

/** The projection a handler's declared return names (`P` or `P[]`), if any. */
function projectionReturnOf(h: Handler): { name: string; many: boolean } | undefined {
  const rt = h.returnType;
  const el = rt?.kind === "array" ? rt.element : rt;
  if (el?.kind !== "entity" || el.declKind !== "projection") return undefined;
  return { name: el.name, many: rt?.kind === "array" };
}
