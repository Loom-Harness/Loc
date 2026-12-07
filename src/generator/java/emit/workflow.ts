import { createInputFields } from "../../../ir/enrich/wire-projection.js";
import {
  bodyIsolation,
  isWorkflowSelfType,
  namesBound,
  nestedSaves,
  reposNeeded,
  type SaveEntry,
  serviceOpReadPorts,
  servicesCalled,
  workflowPostBody,
  workflowRunsInTransaction,
} from "../../../ir/plan/index.js";
import { mergePatchArgs } from "../../../ir/plan/request-slot.js";
import {
  isScalarVariant,
  typeKey,
  unionInstanceName,
  variantTag,
} from "../../../ir/stdlib/unions.js";
import type {
  EnrichedBoundedContextIR,
  ExprIR,
  FieldIR,
  IsolationLevel,
  PayloadIR,
  SystemIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";
import { workflowEmitsCommandRoute } from "../../../ir/types/loom-ir.js";
import {
  operationBodyUsesCurrentUser,
  operationGates,
  workflowNeedsCurrentUser,
} from "../../../ir/util/op-gates.js";
import { collectReachableTypes, valueObjectPool } from "../../../ir/util/reachable-types.js";
import {
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
  workflowEmits,
} from "../../../ir/util/walk.js";
import { notFoundStmtDetail } from "../../../ir/util/wire-policy.js";
import {
  commandCreateEntryResult,
  commandCreateResult,
} from "../../../ir/util/workflow-command-route.js";
import { type WriteScopeContext, writeScopeContext } from "../../../ir/util/write-scope-guards.js";
import { lines } from "../../../util/code-builder.js";
import { plural, snake, workflowFnCamel } from "../../../util/naming.js";
import { workflowPreconditionThrowArgs } from "../../_i18n/domain-floor.js";
import { javaProjectRef, javaRef } from "../../_imports/java.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import type { RequestComponentOwner } from "../../_openapi/request-component-names.js";
import { opUnionResponses } from "../../_payload/union-wire.js";
import {
  workflowParamPayloads,
  workflowParamTypeSeeds,
} from "../../_payload/workflow-param-payloads.js";
import { DOMAIN_NAMES, SCHEMA_NAMES } from "../../_symbols/plan.js";
import { statementSubRegions } from "../../_trace/sourcemap.js";
import { commandCreateCorrelationParam } from "../../_workflow/create-state.js";
import { renderPostBody } from "../../_workflow/post-body.js";
import {
  collectUnionFindLets,
  type PresenceSide,
  presenceSides,
  renderWorkflowStmtChunks,
  type WorkflowStmtTarget,
} from "../../_workflow/stmt-target.js";
import { javaLocals, jsonProp, localOf, movedLocalOrUndefined } from "../java-ident.js";
import { J, javaEventRef } from "../java-symbols.js";
import { authPkg, configPkg, kernelPkg, projectTypesImport, resourcesPkg } from "../layout.js";
import {
  type JavaRenderContext,
  javaValueTypeForId,
  renderJavaExpr,
  renderJavaType,
  withLambdaScope,
} from "../render-expr.js";
import { renderJavaStatements } from "../render-stmt.js";
import { javaRuleParamsTail } from "../wire-policy-java.js";
import { javaHistoryServiceField } from "./audit-history.js";
import { javaNotFoundThrow } from "./common.js";
import { voRecord } from "./dto.js";
import { EMPTY_COMMAND_BODY_PARAM } from "./empty-body-filter.js";
import type { OpFragment } from "./entity.js";
import {
  entryControllerJava,
  entryErrorTestJava,
  entryResultJavaLines,
  entryUnionFiles,
  entryUnionJava,
} from "./entry-result.js";
import {
  javaRecordSchemaAnnotation,
  javaWorkflowCommandDoc,
  renderJavaUnionDocFiles,
  requiredParams,
} from "./openapi-docs.js";
import {
  JAVA_PROJECTION_READS_FIELD,
  javaProjectionRowMethod,
  javaProjectionRowsMethod,
} from "./projection-reads.js";
import { publishesInRowTenant } from "./service.js";
import { renderJavaWorkflowValidators } from "./validator.js";
import {
  bearsNestedRecord,
  collectWireToDomainImports,
  domainToWire,
  referencedValueObjects,
  wireJavaType,
  wireToDomain,
} from "./wire.js";
import {
  JAVA_INSTANCE_READS_FIELD,
  javaInstanceReadMethod,
  javaInstancesReadMethod,
} from "./workflow-instances.js";
import { setterName, workflowStateClass } from "./workflow-state.js";
import {
  type BodySteps,
  bodySteps,
  type JavaStepRendering,
  javaStepLeaves,
  type SentRecordResolver,
  STEPS_CLASS,
  STEPS_FIELD,
  stepDependencies,
  UNDO_ENTRY,
  UNDO_LIST,
} from "./workflow-steps.js";

const VALID = javaRef("jakarta.validation", "Valid");
const NOT_NULL = javaRef("jakarta.validation.constraints", "NotNull");
const APP_EVENT_PUBLISHER = javaRef("org.springframework.context", "ApplicationEventPublisher");
const ISOLATION = javaRef("org.springframework.transaction.annotation", "Isolation");
const MEDIA_TYPE = javaRef("org.springframework.http", "MediaType");
const RESPONSE_ENTITY = javaRef("org.springframework.http", "ResponseEntity");
const JSON_MAPPER = javaRef("tools.jackson.databind.json", "JsonMapper");
const PROBLEM_DETAIL = javaRef("org.springframework.http", "ProblemDetail");
const URI_REF = javaRef("java.net", "URI");
const TX_ASPECT = javaRef(
  "org.springframework.transaction.interceptor",
  "TransactionAspectSupport",
);

/** Render a variant-`match` whose scrutinee is a UNION-FIND binding: the
 *  repository returns the bare success aggregate (null on absence — no union
 *  carrier records exist for finds), so the absence/error variant is
 *  `case null` and the success variant is a total type pattern (which must
 *  come last; Java 21 pattern switch, exhaustive without `default`). */
function renderJavaOptionalTwinMatch(
  m: Extract<ExprIR, { kind: "match" }>,
  renderCtx: JavaRenderContext,
): string {
  const subject = renderJavaExpr(m.subject!, renderCtx);
  const success = m.variantArms.find((a) => !a.isError);
  const error = m.variantArms.find((a) => a.isError);
  const absent = error
    ? renderJavaExpr(error.value, renderCtx)
    : m.otherwise
      ? renderJavaExpr(m.otherwise, renderCtx)
      : "null";
  const arms: string[] = [`      case null -> ${absent};`];
  if (success) {
    const t = success.varType;
    const typeName = t.kind === "entity" || t.kind === "valueobject" ? t.name : "Object";
    const binder = success.binding ?? `__${typeName.toLowerCase()}`;
    arms.push(`      case ${typeName} ${binder} -> ${renderJavaExpr(success.value, renderCtx)};`);
  } else if (m.otherwise) {
    arms.push(`      default -> ${renderJavaExpr(m.otherwise, renderCtx)};`);
  }
  return `switch (${subject}) {\n${arms.join("\n")}\n    }`;
}

/** Spring `Isolation` enum member for a DSL isolation level. */
export function javaIsolation(level: IsolationLevel): string {
  switch (level) {
    case "readUncommitted":
      return "READ_UNCOMMITTED";
    case "readCommitted":
      return "READ_COMMITTED";
    case "repeatableRead":
      return "REPEATABLE_READ";
    case "serializable":
      return "SERIALIZABLE";
  }
}

// ---------------------------------------------------------------------------
// Workflows — cross-aggregate orchestration.  One `<Context>Workflows`
// @Service with a method per workflow (the layered analog of the .NET
// per-workflow Command/Handler pair) and one `<Context>WorkflowsController`
// exposing `POST /workflows/<snake(name)>` → 204 (the cross-backend route
// contract).  Bodies render the WorkflowStmtIR shapes: requires /
// precondition gates, factory-lets through the target aggregate's
// `create(...)` (missing create-inputs filled with null), repo-lets,
// op-calls, and the at-exit saves.
// ---------------------------------------------------------------------------

export interface WorkflowCtx {
  basePkg: string;
  /** Package of the workflow service + request records. */
  pkg: string;
  /** Package of the api unit the context's controllers live in. */
  controllerPkg: string;
  /** Package the saga-state `@Entity` classes live in — a state-bearing
   *  workflow's command method loads-or-allocates its correlation row (F58).
   *  Optional so legacy/test callers that pass no saga packages keep the
   *  pre-F58 (unbound-`this`) shape rather than emitting an unresolvable
   *  import. */
  statePkg?: string;
  /** Package the Spring Data saga-state repositories live in — see `statePkg`. */
  stateRepoPkg?: string;
  /** Route prefix ("/api" in fullstack mode). */
  routePrefix?: string;
  /** resourceName → client class, for `resource-op` calls. */
  resourceClasses?: Map<string, string>;
  /** True when any hosted workflow issues a typed in-system api call (M-T4.8).
   *  Gates the resources-package import independently of `resourceClasses`,
   *  which an api-bound resource never populates. */
  usesRemoteApiOp?: boolean;
  /** Package the resource client classes live in. */
  resourcesPkg?: string;
  /** category-resolved package lookups for cross-package imports. */
  entityPkgOf: (aggName: string) => string;
  repoPkgOf: (aggName: string) => string;
  /** Package the `<Vo>Request` / `<Vo>Response` records for a value object
   *  live in — they're emitted into the application (service) package of an
   *  aggregate that references the VO (`dto.ts`).  A VO-typed workflow param
   *  (`workflow X { create(amount: Money) }`) yields a `MoneyRequest`
   *  component in the workflow Request record, which sits in a DIFFERENT
   *  package, so it must be imported explicitly (the aggregate-create
   *  Request DTO gets it for free by co-location).  Returns null when no
   *  aggregate references the VO (shouldn't happen for a param-reachable VO). */
  voRequestPkgOf?: (voName: string) => string | null;
  /** Package the `domainService` beans live in — a `reading`-tier service a
   *  workflow calls is constructor-injected (`@Service` bean), imported from
   *  here (domain-services.md rev. 4).  Optional; absent ⇒ no reading
   *  service is injected (pure-only / legacy callers). */
  domainServicePkg?: string;
  /** The request a workflow `send` constructs, per sent record. */
  sentRecord?: SentRecordResolver;
}

const baseRenderCtx = { thisName: "this" };

/** The saga-state repository field name (`fulfillmentStateRepository`) — the
 *  same name `dispatch.ts` / `workflow-instances.ts` inject under. */
function stateRepoField(wf: WorkflowIR): string {
  return `${DOMAIN_NAMES.java.stem(wf.name)}StateRepository`;
}

/** Aggregates whose repository the given workflow BODIES touch — repo binds,
 *  factory-lets, deletes, and every save (at exit, per iteration, per `if-let`
 *  branch).  Each one becomes an injected `<Agg>Repository` field on the class
 *  that renders those bodies.
 *
 *  Rides the shared `walkWorkflowStmtsDeep`.  The hand-rolled recursion this
 *  replaces descended into `for-each` bodies ONLY — an `if-let` branch's binds
 *  and its `savesInThen` / `savesInElse` were invisible. */
function reposInBodies(
  bodies: readonly (readonly WorkflowStmtIR[])[],
  saves: readonly { repoName: string; aggName: string }[],
  ctx: EnrichedBoundedContextIR,
): string[] {
  const inCtx = new Set(ctx.aggregates.map((a) => a.name));
  return [
    ...new Set(
      reposNeeded(bodies, saves)
        .map((r) => r.aggName)
        .filter((a) => inCtx.has(a)),
    ),
  ];
}

/** Repositories the COMMAND path of a workflow touches — the primary-create
 *  facade body plus its exit saves.  This is what `WorkflowsService` renders. */
export function reposUsed(wf: WorkflowIR, ctx: EnrichedBoundedContextIR): string[] {
  return reposInBodies([wf.statements], wf.savesAtExit, ctx);
}

/** Repositories the EVENT-DISPATCH path of a workflow touches — every `on`
 *  reactor and every `create` starter (the event-triggered ones the dispatcher
 *  renders included), with their saves.
 *
 *  `<Ctx>Dispatcher` renders those bodies, and it used to size its injected
 *  repository set with `reposUsed` — i.e. from `wf.statements`, the PRIMARY
 *  CREATE facade.  A reactor-only workflow has an empty facade, so a body
 *  reading `Follows` and saving a `Note` compiled to
 *  `followsRepository.runFindAllByFollowersOf(...)` / `notesRepository.save(n)`
 *  against fields the class never declared: `javac: cannot find symbol`. */
export function reactorReposUsed(wf: WorkflowIR, ctx: EnrichedBoundedContextIR): string[] {
  const bodies = [
    ...(wf.creates ?? []).map((c) => c.statements),
    ...(wf.subscriptions ?? []).map((o) => o.statements),
  ];
  const saves = [
    ...(wf.creates ?? []).flatMap((c) => c.savesAtExit),
    ...(wf.subscriptions ?? []).flatMap((o) => o.savesAtExit),
  ];
  return reposInBodies(bodies, saves, ctx);
}

// The Java leaf table for the shared workflow statement spine
// (`_workflow/stmt-target.ts`). Built per render call so it captures the
// `ctx` and the `renderCtx` (the expression leaves write their own import
// markers, M-T9.86). The dispatch + `for-each`
// recursion live in the spine; the base indent (8 spaces) is threaded in by
// the driver and `for-each` bodies step +`indentUnit` (4 spaces), matching
// the pre-seam hand-indentation exactly.
/** The package resolver for the unions a workflow / handler body can match
 *  over: a domain service's return union has its carrier records in the
 *  services package, an aggregate operation's in that aggregate's entity
 *  package (`let r = a.withdraw(x)`).  A body in another package imports
 *  them from there. */
export function domainServiceUnionPkgOf(
  ctx: EnrichedBoundedContextIR,
  servicesPkg: string | undefined,
  entityPkgOf?: (aggName: string) => string,
): ((unionName: string) => string | undefined) | undefined {
  const pkgs = new Map<string, string>();
  if (servicesPkg) {
    for (const svc of ctx.domainServices ?? []) {
      for (const op of svc.operations) {
        if (op.returnType?.kind === "union") {
          pkgs.set(unionInstanceName(op.returnType.variants), servicesPkg);
        }
      }
    }
  }
  if (entityPkgOf) {
    for (const agg of ctx.aggregates) {
      for (const op of agg.operations) {
        const name =
          op.returnType?.kind === "union" ? unionInstanceName(op.returnType.variants) : undefined;
        if (name && !pkgs.has(name)) pkgs.set(name, entityPkgOf(agg.name));
      }
    }
  }
  return pkgs.size > 0 ? (u) => pkgs.get(u) : undefined;
}

export function javaWorkflowStmtTarget(
  ctx: EnrichedBoundedContextIR,
  renderCtx: JavaRenderContext = baseRenderCtx,
  /** When set, `emit` appends the constructed event to this list var (the
   *  saga dispatcher re-publishes it after saves) instead of logging it
   *  (the command-workflow facade behaviour).  Omitted ⇒ log, byte-identical. */
  emitSink?: string,
  /** Let-bound names whose RHS was a UNION-returning find.  The Java
   *  repository emits such a find returning the bare success aggregate
   *  (nullable on absence) and NO `<Union>_<Tag>` carrier records — so a
   *  variant-`match` over one of these bindings renders a null-check switch,
   *  not the carrier-pattern switch `matchVariant` emits for operation
   *  unions (whose carriers DO exist). */
  unionFindLets: ReadonlySet<string> = new Set(),
  /** The saga row's correlation field, when the body renders against a row
   *  that `_allocate(__key)` already keyed (the command-workflow facade).  The
   *  JPA state entity exposes no setter for its key — the assignment spelling
   *  of the correlation rule (`orderId := order`, M-T6.62) selects the row, it
   *  does not mutate it — so the `assign` arm renders nothing for it instead
   *  of `state.setOrderId(order)` (javac: cannot find symbol). */
  fixedKeyField?: string,
  /** The injected `ApplicationEventPublisher` field, when this body runs on the
   *  command path (`<Ctx>Workflows`).  Each save a `for` iteration or an
   *  `if let` branch renders is then followed by publishing what that
   *  aggregate drained — the same line the exit saves get (M-T4.3 item 6).
   *  Omitted ⇒ the saves render bare, byte-identical (the reactor dispatcher
   *  re-publishes on its own). */
  publisher?: string,
  /** The body's write-scope requirement — present on a command body (a
   *  workflow's command method, an explicit command handler); a reactor
   *  passes none. */
  writeScope?: WriteScopeContext,
  /** The generated `auth` package — set when a save may publish a
   *  tenant-scoped stream's events (see `javaPublishDrained`). */
  authPkg?: string,
  /** How the body's `send` and `step` render; absent on a body that holds none. */
  steps?: JavaStepRendering,
): WorkflowStmtTarget {
  // The `T or E` results a send bound: they are the handler's wire union.
  const sentUnions = new Set<string>();
  // The Java local a body binding (`let` / repo / factory / for-each / if-let
  // name) is declared under: the keyword-escaped `.ddd` spelling (`jid` —
  // `let new` → `new_`, the spelling `renderRef` reads it back under), unless
  // the caller's `withLetLocals` moved it off a name the enclosing method
  // spells itself.  Use sites follow through the same `letExpr` hook.
  const bound = (name: string): string => boundLocal(renderCtx, name);
  const saveLines = (inner: string, save: { name: string; aggName: string }): string[] => [
    `${inner}${repoField(save.aggName)}.save(${bound(save.name)});`,
    ...(publisher
      ? [
          `${inner}${javaPublishDrained(
            bound(save.name),
            publisher,
            ctx.aggregates.find((a) => a.name === save.aggName),
            authPkg,
          )}`,
        ]
      : []),
  ];
  return {
    ...(steps ? javaStepLeaves(steps, (e) => renderJavaExpr(e, renderCtx), sentUnions, bound) : {}),
    indentUnit: "    ",
    precondition: (s, indent) => {
      return [
        `${indent}if (!(${renderJavaExpr(s.expr, renderCtx)})) throw new DomainException(${workflowPreconditionThrowArgs(s, "DomainException.Kind.PRECONDITION")}${s.message ? javaRuleParamsTail(s, (e) => renderJavaExpr(e, renderCtx)) : ""});`,
      ];
    },
    requires: (s, indent) => {
      return [
        `${indent}if (!(${renderJavaExpr(s.expr, renderCtx)})) throw new ForbiddenException(${JSON.stringify(`Forbidden: ${s.source}`)});`,
      ];
    },
    factoryLet: (s, indent) => {
      // Positional create over the target aggregate's create-input list;
      // fields the workflow doesn't supply are filled with null (the
      // .NET handler passes named nulls the same way).
      const agg = ctx.aggregates.find((a) => a.name === s.aggName);
      if (!agg) throw new Error(`workflow factory-let: unknown aggregate '${s.aggName}'`);
      const byName = new Map(s.fields.map((f) => [f.name, f.value]));
      const args = createInputFields(agg).map((f) => {
        const v = byName.get(f.name);
        if (!v) return "null";
        return renderJavaExpr(v, renderCtx);
      });
      return [
        `${indent}var ${bound(s.name)} = ${javaProjectRef(s.aggName)}.create(${args.join(", ")});`,
      ];
    },
    repoLet: (s, indent) => {
      const args = s.args.map((a) => renderJavaExpr(a, renderCtx)).join(", ");
      // The method name is rendered VERBATIM — `getById` is the built-in load,
      // anything else is a declared `find` the repository interface emits under
      // exactly that name, and the args are already domain-typed by the lowerer.
      //
      // Deliberately NO special case for a find literally named `byId`.  No
      // other backend has one (`_orders.ById(...)`, `orders.by_id(...)`), and
      // both halves of such a case are wrong: renaming it to `getById` calls a
      // method the declared find is not,
      // and the wrap re-wraps an argument that is ALREADY an `<Agg>Id` whenever
      // the caller passes an `Agg id` param — `getById(new OrderId(orderId))`
      // where `orderId` is an `OrderId`, which does not compile.
      // The two optional reads that do not answer `T`-or-null directly: a
      // criterion read runs the shared retrieval for one row (the `if let`
      // lookup), and `findById` answers `Optional<T>`.  A widened read
      // (`… ignoring …`) calls its own method, which answers `T`-or-null.
      if (s.op === "select-one" && s.retrievalName) {
        const rendered = s.args.map((a) => renderJavaExpr(a, renderCtx));
        return [
          `${indent}var ${bound(s.name)} = ${firstRowOf(repoField(s.aggName), s.retrievalName, rendered)};`,
        ];
      }
      if (s.op === "load-optional" && !s.bypassRead) {
        return [
          `${indent}var ${bound(s.name)} = ${repoField(s.aggName)}.findById(${args}).orElse(null);`,
        ];
      }
      return [`${indent}var ${bound(s.name)} = ${repoField(s.aggName)}.${s.method}(${args});`];
    },
    // The row's trail through the aggregate service's history read — the method
    // the history route calls — so the reachability probe through the entity
    // read (absent or out of scope → 404) and the masked-field drop have one
    // implementation.  The read gate is a leading `requires`.  Only an explicit
    // query handler injects the service (`loom.history-read-placement`).
    // A workflow's instance rows through the context's instance-read service —
    // the methods the instance routes call.  The read gate is a leading
    // `requires`.  Only an explicit query handler injects the service
    // (`loom.instance-read-placement`).
    // A folded projection's rows through the context's projection-read
    // service — the methods its read routes call.  The read gate is a leading
    // `requires`; only an explicit query handler injects the service
    // (`loom.projection-read-placement`).
    projectionLet: (s, indent) => {
      const p = { name: s.projectionName };
      if (s.read.op === "all")
        return [
          `${indent}var ${bound(s.name)} = ${JAVA_PROJECTION_READS_FIELD}.${javaProjectionRowsMethod(p)}();`,
        ];
      const key = renderJavaExpr(s.read.key, renderCtx);
      return [
        `${indent}var ${bound(s.name)} = ${JAVA_PROJECTION_READS_FIELD}.${javaProjectionRowMethod(p)}(${key}.value())`,
        `${indent}    .orElseThrow(() -> ${javaNotFoundThrow(DOMAIN_NAMES.java.type(s.projectionName), `${key}.value()`)});`,
      ];
    },
    instanceLet: (s, indent) => {
      if (s.read.op === "all")
        return [
          `${indent}var ${bound(s.name)} = ${JAVA_INSTANCE_READS_FIELD}.${javaInstancesReadMethod({ name: s.workflowName })}();`,
        ];
      const key = renderJavaExpr(s.read.key, renderCtx);
      return [
        `${indent}var ${bound(s.name)} = ${JAVA_INSTANCE_READS_FIELD}.${javaInstanceReadMethod({ name: s.workflowName })}(${key}.value())`,
        `${indent}    .orElseThrow(() -> ${javaNotFoundThrow(DOMAIN_NAMES.java.type(s.workflowName), `${key}.value()`)});`,
      ];
    },
    historyLet: (s, indent) => [
      `${indent}var ${bound(s.name)} = ${javaHistoryServiceField(s.aggName)}.history${s.aggName}(${renderJavaExpr(s.id, renderCtx)});`,
    ],
    exprLet: (s, indent) => {
      // A variant-`match` over a UNION-FIND binding matches the nullable
      // success aggregate — render `case null` + a total type pattern
      // instead of the (non-existent) union carrier patterns.
      if (
        s.expr.kind === "match" &&
        s.expr.subject?.kind === "ref" &&
        unionFindLets.has(s.expr.subject.name)
      ) {
        return [
          `${indent}var ${bound(s.name)} = ${renderJavaOptionalTwinMatch(s.expr, renderCtx)};`,
        ];
      }
      return [`${indent}var ${bound(s.name)} = ${renderJavaExpr(s.expr, renderCtx)};`];
    },
    // `field := value` — own-state mutation.  The persisted correlation row's
    // fields are package-private, so the cross-package dispatcher writes through
    // the public JavaBean setter (`state.setAttempts(1)`); `repo.save(state)`
    // at handler exit flushes it.
    assign: (s, indent) => {
      if (
        fixedKeyField !== undefined &&
        s.target.segments.length === 1 &&
        s.target.segments[0] === fixedKeyField
      ) {
        return [
          `${indent}// \`${fixedKeyField}\` is the correlation key: fixed by \`_allocate(__key)\` above, never re-set.`,
        ];
      }
      return [
        `${indent}${renderCtx.thisName}.${setterName(s.target.segments[0]!)}(${renderJavaExpr(s.value, renderCtx)});`,
      ];
    },
    opCall: (s, indent) => {
      // A merge patch (RS-47) passes the stored value for a key the request
      // left out of `patched` (null: every key was sent).
      const patch = mergePatchArgs(ctx, s);
      const rendered = s.args.map((a, i) => {
        const value = renderJavaExpr(a, renderCtx);
        const field = patch?.[i]?.field;
        return field === undefined
          ? value
          : `(patched == null || patched.contains(${JSON.stringify(field)}) ? ${value} : ${bound(s.target)}.${DOMAIN_NAMES.java.prop(field)}())`;
      });
      // Aggregate ops that reference currentUser take it as a trailing
      // parameter (the entity emitter appends it) — thread it through.
      const targetOp = ctx.aggregates
        .find((a) => a.name === s.aggName)
        ?.operations.find((o) => o.name === s.op);
      const callArgs = [...rendered];
      if (targetOp && operationBodyUsesCurrentUser(targetOp)) callArgs.push("currentUser");
      // The op's authorization gate is hoisted out of the entity (op-gates.ts),
      // so EVERY caller owns it — this inline op-call included.  Emitting it
      // here is what keeps the hoist enforcement-neutral instead of silently
      // dropping the check on the non-HTTP path.
      const gateLines = (targetOp ? operationGates(targetOp) : []).map((g) => {
        const pred = renderJavaExpr(g.expr, {
          ...renderCtx,
          thisName: bound(s.target),
          accessorProps: true,
          paramExpr: (name) => {
            const i = targetOp!.params.findIndex((q) => q.name === name);
            return i >= 0 ? rendered[i] : undefined;
          },
        });
        return `${indent}if (!(${pred})) throw new ForbiddenException(${JSON.stringify(
          `Forbidden: ${g.source}`,
        )});`;
      });
      // `let r = a.op(…)` binds the call's value; the bare statement discards it.
      const bind = s.result ? `var ${bound(s.result.name)} = ` : "";
      return [
        ...gateLines,
        `${indent}${bind}${bound(s.target)}.${DOMAIN_NAMES.java.op(s.op)}(${callArgs.join(", ")});`,
      ];
    },
    repoDelete: (s, indent) => {
      // `<Repo>.delete(o)` → `<repo>.delete(<entity>)`.  The Spring Data
      // repository's `delete` takes the AGGREGATE (not its id), so the entity
      // ref renders directly; repo field keyed by aggregate (see `repoField`).
      return [`${indent}${repoField(s.aggName)}.delete(${renderJavaExpr(s.entity, renderCtx)});`];
    },
    emit: (s, indent) => {
      // Workflow-level emission has no aggregate stream to ride: the
      // event record is constructed (so its shape stays compile-checked)
      // and logged with the same `domain_event` envelope the per-aggregate
      // publishEvents uses.  Java events are positional records — order
      // the emit site's `name: value` pairs by the declared field order.
      const declared = ctx.events.find((e) => e.name === s.eventName);
      const rendered = new Map(s.fields.map((f) => [f.name, renderJavaExpr(f.value, renderCtx)]));
      const args = declared
        ? declared.fields.map((f) => rendered.get(f.name) ?? "null").join(", ")
        : [...rendered.values()].join(", ");
      return emitSink
        ? [`${indent}${emitSink}.add(new ${javaEventRef(s.eventName)}(${args}));`]
        : [
            `${indent}{ var __ev = new ${javaEventRef(s.eventName)}(${args}); CatalogLog.event(${javaLogEvent("eventDispatched")}, "event_type", __ev.getClass().getSimpleName()); }`,
          ];
    },
    repoRun: (s, indent) => {
      const args = s.retrievalArgs.map((a) => renderJavaExpr(a, renderCtx));
      // Call-site page rides the `(…, Integer offset, Integer limit)`
      // port overload; absent halves pass null (no skip / no cap).
      if (s.page) {
        args.push(
          s.page.offset ? renderJavaExpr(s.page.offset, renderCtx) : "null",
          s.page.limit ? renderJavaExpr(s.page.limit, renderCtx) : "null",
        );
      }
      return [
        `${indent}var ${bound(s.name)} = ${repoField(s.aggName)}.run${DOMAIN_NAMES.java.type(s.retrievalName)}(${args.join(", ")});`,
      ];
    },
    saveBefore: (entries, indent) => entries.flatMap((sv) => saveLines(indent, sv)),
    forEach: (s, indent, body) => {
      // The spine renders `body` at `indent + indentUnit`; per-iteration
      // saves sit at the same depth.
      const inner = `${indent}    `;
      const saves = s.savesPerIteration.flatMap((save) => saveLines(inner, save));
      return [
        `${indent}for (var ${bound(s.var)} : ${renderJavaExpr(s.iterable, renderCtx)}) {`,
        ...body,
        ...saves,
        `${indent}}`,
      ];
    },
    ifLet: (s, indent, thenLines, elseLines) => {
      // `if let o = Repo.find(<Criterion>) { … } else { … }` → run the shared
      // `findAllBy<Criterion>` retrieval with the `(…, offset, limit)` overload
      // capped at 1, take the first row via `stream().findFirst().orElse(null)`,
      // and branch.  Each branch's dirty bindings save inside it.
      const args = s.retrievalArgs.map((a) => renderJavaExpr(a, renderCtx));
      // A declared optional find (`findMethod`) is emitted on the repository
      // under its own name and answers the aggregate or `null` directly.
      // `findById` answers `Optional<T>`; a `bound` source narrows an optional
      // binding already in scope.
      const lookup =
        s.op === "bound"
          ? args.join(", ")
          : s.findMethod
            ? `${repoField(s.aggName)}.${s.findMethod}(${args.join(", ")})`
            : s.op === "load-optional"
              ? `${repoField(s.aggName)}.findById(${args.join(", ")}).orElse(null)`
              : firstRowOf(repoField(s.aggName), s.retrievalName, args);
      const inner = `${indent}    `;
      const thenSaves = s.savesInThen.flatMap((sv) => saveLines(inner, sv));
      const elseSaves = s.savesInElse.flatMap((sv) => saveLines(inner, sv));
      const out = [
        `${indent}var ${bound(s.var)} = ${lookup};`,
        `${indent}if (${bound(s.var)} != null) {`,
        ...thenLines,
        ...thenSaves,
      ];
      if (elseLines.length > 0 || elseSaves.length > 0) {
        out.push(`${indent}} else {`, ...elseLines, ...elseSaves, `${indent}}`);
      } else {
        out.push(`${indent}}`);
      }
      return out;
    },
    if: (s, indent, thenLines, elseLines) => {
      // `if c { … } else { … }` → a Java `if`; each branch's dirty bindings
      // save at that branch's end.
      const inner = `${indent}    `;
      const elseSaves = s.savesInElse.flatMap((sv) => saveLines(inner, sv));
      const out = [
        `${indent}if (${renderJavaExpr(s.cond, renderCtx)}) {`,
        ...thenLines,
        ...s.savesInThen.flatMap((sv) => saveLines(inner, sv)),
      ];
      if (elseLines.length > 0 || elseSaves.length > 0) {
        out.push(`${indent}} else {`, ...elseLines, ...elseSaves);
      }
      out.push(`${indent}}`);
      return out;
    },
    variantMatch: (s, indent, armLines, elseLines) => {
      // A `T?` subject: `if (x != null) { var b = x; … } else { … }`.  A tagged
      // union: an arrow switch over the sealed union's `<Union>_<Tag>` carrier
      // records — each case its own block, so two arms may bind one name; a
      // pattern needs a binder even when the arm reads none (`_` is
      // preview-only on Java 21), a scalar variant's binding reads its
      // carrier's `value()`, and a switch that leaves a variant out with no
      // `else` gets an empty `default` (a pattern switch must be exhaustive).
      // Each branch saves what it dirtied at its own end.
      const subject = renderJavaExpr(s.subject, renderCtx);
      const inner = `${indent}    `;
      const savesAt = (pad: string, saves: readonly { name: string; aggName: string }[]) =>
        saves.flatMap((sv) => saveLines(pad, sv));
      // An error arm over a guarded call's result drops the call's change first:
      // the entity is managed, and the commit would flush it otherwise.
      const discardsAt = (
        pad: string,
        drops: readonly { name: string; aggName: string }[] | undefined,
      ) => (drops ?? []).map((d) => `${pad}${repoField(d.aggName)}.discard(${bound(d.name)});`);
      if (s.subjectShape === "absence") {
        const { present, absent } = presenceSides(s, armLines, elseLines);
        const lines = (side: PresenceSide | undefined) =>
          side
            ? [
                ...(side.binding ? [`${inner}var ${bound(side.binding)} = ${subject};`] : []),
                ...side.lines,
                ...savesAt(inner, side.saves),
              ]
            : [];
        const out = [`${indent}if (${subject} != null) {`, ...lines(present)];
        if (absent) out.push(`${indent}} else {`, ...lines(absent));
        out.push(`${indent}}`);
        return out;
      }
      const variants = s.subjectType?.kind === "union" ? s.subjectType.variants : [];
      // A send's `T or E` result is the handler's wire union: its carriers are
      // the `<Union>Response_<Tag>` records of the handlers' package.
      const sentUnion = s.subject.kind === "ref" && sentUnions.has(s.subject.name);
      const unionName = unionInstanceName(variants);
      const shift = (ls: readonly string[]) => ls.map((l) => (l.length > 0 ? `    ${l}` : l));
      const caseInner = `${indent}        `;
      const out = [`${indent}switch (${subject}) {`];
      s.arms.forEach((arm, i) => {
        const carrierName = `${unionName}${sentUnion ? "Response" : ""}_${variantTag(arm.varType)}`;
        const carrierPkg = sentUnion ? undefined : renderCtx.unionPkgOf?.(unionName);
        const carrier = carrierPkg ? javaRef(carrierPkg, carrierName) : carrierName;
        const scalar = isScalarVariant(arm.varType);
        const binder =
          arm.binding && !scalar
            ? DOMAIN_NAMES.java.binding(arm.binding)
            : arm.binding
              ? `${DOMAIN_NAMES.java.binding(arm.binding)}Carrier`
              : `unusedArm${i}`;
        out.push(
          `${indent}    case ${carrier} ${binder} -> {`,
          ...discardsAt(caseInner, arm.discardsInArm),
          ...(arm.binding && scalar
            ? [`${caseInner}var ${DOMAIN_NAMES.java.binding(arm.binding)} = ${binder}.value();`]
            : []),
          ...shift(armLines[i]!),
          ...savesAt(caseInner, arm.savesInArm),
          `${indent}    }`,
        );
      });
      const named = new Set(s.arms.map((a) => typeKey(a.varType)));
      if (s.elseBody) {
        out.push(
          `${indent}    default -> {`,
          ...discardsAt(caseInner, s.discardsInElse),
          ...shift(elseLines),
          ...savesAt(caseInner, s.savesInElse),
          `${indent}    }`,
        );
      } else if (!variants.every((v) => named.has(typeKey(v)))) {
        out.push(`${indent}    default -> { }`);
      }
      out.push(`${indent}}`);
      return out;
    },
    // Bare resource-op statement (`files.put(k, v)`) — the expression
    // renderer's `resource-op` arm dispatches through resourceClasses.
    resourceCall: (s, indent) => {
      return [`${indent}${renderJavaExpr(s.call, renderCtx)};`];
    },
    // Bare `Transfer.run(src, dst, amount)` domain-service call
    // (domain-services.md rev. 4, the `mutating` tier).  `renderJavaExpr` emits
    // a static `Transfer.run(...)` (pure/mutating) or instance bean call
    // (reading).  The mutated args are JPA-managed entities → dirty-checking
    // flushes them at the `@Transactional` boundary (plus the explicit
    // exit-`save` the workflow emits for new aggregates).
    domainServiceCall: (s, indent) => {
      const bind = s.result ? `var ${bound(s.result.name)} = ` : "";
      return [`${indent}${bind}${renderJavaExpr(s.call, renderCtx)};`];
    },
    // The exception a by-id miss throws, so the advice's not-found arm renders
    // the identical ProblemDetails.
    notFound: (s, indent) => [
      `${indent}throw new AggregateNotFoundException(${JSON.stringify(notFoundStmtDetail(s))});`,
    ],
    // A held row is re-loaded through `getById` — the write-scope load every
    // mutation route uses — before the statement mutates or deletes it; a row
    // outside the caller's write scope throws the same not-found (→ 404), and
    // the workflow's `@Transactional` method (a write-scope re-check runs in a
    // transaction) rolls back.
    ...(writeScope
      ? {
          writeScope: {
            cx: writeScope,
            guard: (g, indent) => [
              `${indent}${repoField(g.aggName)}.getById(${bound(g.name)}.id());`,
            ],
          },
        }
      : {}),
  };
}

/** The first row of a criterion retrieval run, or `null` — the single-result
 *  read behind `Repo.find(<Criterion>)` in a `let` and an `if let`: the
 *  `(…, offset, limit)` overload capped at 1. */
function firstRowOf(field: string, retrievalName: string, args: readonly string[]): string {
  return `${field}.run${DOMAIN_NAMES.java.type(retrievalName)}(${[...args, "null", "1"].join(", ")}).stream().findFirst().orElse(null)`;
}

/** Publish what a just-saved aggregate drained (`pullEvents()`) on Spring's
 *  in-process bus.  In a workflow that runs in a transaction this is inside
 *  its `@Transactional` method, so the reactors' `@TransactionalEventListener
 *  (AFTER_COMMIT)` entry (`ReactorListener`, dispatch.ts) delivers each event
 *  only once the workflow commits and never on a rollback (outside one, the
 *  save has already committed and `fallbackExecution` delivers at once), while the durable
 *  outbox's plain `@EventListener` still records its row inside the
 *  transaction (D-WRITE-TX). */
function publishDrainedLine(binding: string, publisher: string): string {
  return `for (var __e : ${binding}.pullEvents()) ${publisher}.publishEvent(__e);`;
}

/** Publish what a just-saved aggregate drained, in the right event origin.  A
 *  tenant-scoped event stream's events carry the STREAM's tenant
 *  (`stream-tenancy.ts`): the outbox capture, the channel envelope and a fold
 *  read the ambient origin, so when the raising principal's tenant is not the
 *  stream's the publish runs in the stream tenant's event-origin frame — the twin of the aggregate service's
 *  `publishEvents`.  Every other aggregate publishes in the caller's frame.
 *  `authPkg` is the generated `auth` package (`<base>.auth`). */
export function javaPublishDrained(
  binding: string,
  publisher: string,
  agg: Parameters<typeof publishesInRowTenant>[0] | undefined,
  authPkg: string | undefined,
): string {
  if (!agg || !authPkg || !publishesInRowTenant(agg)) return publishDrainedLine(binding, publisher);
  return (
    `{ var __s = ${binding}; var __o = ${authPkg}.User.currentEventOrigin(); ` +
    `var __t = java.util.Objects.toString(__s.tenantId(), null); ` +
    `Runnable __pub = () -> { for (var __e : __s.pullEvents()) ${publisher}.publishEvent(__e); }; ` +
    `if (java.util.Objects.equals(__o == null ? null : __o.tenant(), __t)) __pub.run(); ` +
    `else ${authPkg}.CurrentUserAccessor.runAsEventOrigin(new ${authPkg}.EventOrigin(__t, __o == null ? null : __o.causedBy()), __pub); }`
  );
}

/** The `<Ctx>Workflows` field holding Spring's `ApplicationEventPublisher`. */
const WORKFLOW_PUBLISHER = "eventPublisher";

/** Does a command workflow's body raise anything the publisher must carry —
 *  an aggregate save (whose drained events it publishes) or a workflow-level
 *  `emit`?  Rides the exhaustive walker, so a save or an `emit` nested in an
 *  `if let` / `for` branch counts. */
function workflowPublishes(wf: WorkflowIR): boolean {
  if (wf.savesAtExit.length > 0) return true;
  // A save staged inside a loop iteration, an `if let` branch or a `match` arm
  // publishes what it drained, exactly like an exit save.
  return anyWorkflowStmt(wf, (s) => s.kind === "emit" || nestedSaves(s).length > 0);
}

function anyWorkflowStmt(wf: WorkflowIR, pred: (s: WorkflowStmtIR) => boolean): boolean {
  let found = false;
  for (const top of wf.statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (pred(s)) found = true;
    });
  }
  return found;
}

/** Names every generated workflow / reactor / handler METHOD body may spell
 *  itself regardless of its shape: the per-dispatch child frame, the emit and
 *  catch temporaries, and the class names a body dereferences by SIMPLE name
 *  (a local of the same name would win JLS §6.5.2 name classification and turn
 *  `CatalogLog.event(…)` into a member access on the local). */
export const WORKFLOW_BODY_FIXED_NAMES: readonly string[] = [
  "__frame",
  "__e",
  "__ev",
  "__events",
  "eventPublisher",
  "CatalogLog",
  "RequestContext",
  "DomainException",
  "ForbiddenException",
];

/** The bean fields + class names a workflow statement BODY dereferences: the
 *  `<agg>Repository` field (and `<Agg>` class, for `<Agg>.create(...)`) of every
 *  repository the bodies touch, plus every domain service the bodies call
 *  (the injected reading-tier bean field and the static service class).  A
 *  `.ddd` param bound to a local of one of these names shadows it — the
 *  collision `javaLocals` steers the param local off. */
export function workflowBodyDerefNames(
  bodies: readonly (readonly WorkflowStmtIR[])[],
  saves: readonly { repoName: string; aggName: string }[],
  ctx: EnrichedBoundedContextIR,
): string[] {
  const out = [...WORKFLOW_BODY_FIXED_NAMES];
  for (const a of reposInBodies(bodies, saves, ctx)) out.push(repoField(a), a);
  for (const body of bodies) {
    for (const top of body) {
      walkWorkflowStmtExprsDeep(top, (e) => {
        if (e.kind === "call" && e.callKind === "domain-service" && e.serviceRef) {
          out.push(e.serviceRef.service, DOMAIN_NAMES.java.stem(e.serviceRef.service));
        }
      });
    }
  }
  return out;
}

/** `base` extended with a `letExpr` that moves each of `names` (a body's
 *  `let`-style bindings) off `reserved` — the names the enclosing generated
 *  METHOD spells itself (its parameters, `request`, the saga row `state` /
 *  `__key`, the bean fields the body dereferences, …).  A `let request = …`
 *  inside `letW(LetWRequest request)` redeclared the parameter; a
 *  `let ordersRepository = …` shadowed the field the exit save dereferences.
 *  Also seeds the lambda scope with all of them (`withLambdaScope`).  Adds no
 *  `letExpr` when nothing collides, so a non-colliding body is byte-identical. */
export function withLetLocals(
  base: JavaRenderContext,
  names: readonly string[],
  reserved: ReadonlySet<string>,
): JavaRenderContext {
  const locals = javaLocals(names, reserved);
  // Every one of those names (and the bindings' declared spellings) is a
  // local of the method — a body lambda may not redeclare it either.
  const scoped = withLambdaScope(base, [...reserved, ...names.map((n) => localOf(locals, n))]);
  if (!names.some((n) => movedLocalOrUndefined(locals, n) !== undefined)) return scoped;
  return { ...scoped, letExpr: (n) => movedLocalOrUndefined(locals, n) ?? base.letExpr?.(n) };
}

/** A render context's local for a body binding (`withLetLocals`), else the
 *  keyword-escaped `.ddd` spelling (`jid`) — the one spelling the spine's
 *  declarations, its uses and the exit saves a caller renders outside it
 *  share. */
export function boundLocal(renderCtx: JavaRenderContext, name: string): string {
  return renderCtx.letExpr?.(name) ?? DOMAIN_NAMES.java.binding(name);
}

export function repoField(aggName: string): string {
  return `${DOMAIN_NAMES.java.stem(plural(aggName))}Repository`;
}

/** Normalise the optional flag into the type (mirrors `dto.ts` / `service.ts`'s
 *  `eff`) so the wire helpers see one canonical shape. */
function effType(t: TypeIR, optional: boolean): TypeIR {
  return optional && t.kind !== "optional" ? { kind: "optional", inner: t } : t;
}

/** `private static <Vo> to<Vo>(<Vo>Request request)` mappers for every value
 *  object reachable (transitively) from a command-workflow's params — the
 *  workflow-service twin of `service.ts`'s per-aggregate VO mappers, which a
 *  VO-typed param's `wireToDomain` (`to<Vo>(request.x())`) call needs.  Returns
 *  the body lines and accumulates the inbound-conversion imports. */
function workflowVoMappers(
  ctx: EnrichedBoundedContextIR,
  workflows: readonly WorkflowIR[],
  imports: Set<string>,
  basePkg: string,
): string[] {
  const voLookup = new Map(ctx.valueObjects.map((v) => [v.name, v.fields] as const));
  // Seeds include a payload param's OWN field types: a VO reachable only
  // THROUGH a payload (`command FileClaim { total: Money }`) needs its
  // `toMoney(...)` mapper too, because `workflowPayloadMappers` calls it.
  // The closure through VO fields is the shared one every backend uses.
  const { valueObjects: voNames } = collectReachableTypes(
    workflowParamTypeSeeds(workflows, ctx),
    ctx.valueObjects,
  );
  return [...voNames].sort().flatMap((vo) => {
    const fields: readonly FieldIR[] = voLookup.get(vo) ?? [];
    const args = fields
      .map((f) =>
        wireToDomain(
          effType(f.type, !!f.optional),
          `request.${DOMAIN_NAMES.java.prop(f.name)}()`,
          `/${f.name}`,
          undefined,
          "at",
        ),
      )
      .join(", ");
    for (const f of fields) collectWireToDomainImports(f.type, imports, basePkg);
    return [
      `    private static ${javaProjectRef(vo, "valueobject")} to${vo}(${vo}Request request, String at) {`,
      `        return new ${javaProjectRef(vo, "valueobject")}(${args});`,
      `    }`,
      ``,
    ];
  });
}

/** `private static <P> to<P>(<P>Response request)` mappers for the declared
 *  record payloads a command-workflow param names — the payload twin of
 *  `workflowVoMappers`.  A payload param's body reads (`c.cargo()`) are typed
 *  at the DOMAIN type by the statement renderer, so the wire record has to be
 *  converted on the way in exactly as a VO is: without it `Claim.create(
 *  c.cargo(), …)` passed a `UUID` where a `CargoId` is declared. */
function workflowPayloadMappers(
  payloads: readonly PayloadIR[],
  imports: Set<string>,
  basePkg: string,
): string[] {
  return payloads.flatMap((pl) => {
    const args = pl.fields
      .map((f) =>
        wireToDomain(
          effType(f.type, !!f.optional),
          `request.${f.name}()`,
          `/${f.name}`,
          undefined,
          "at",
        ),
      )
      .join(", ");
    for (const f of pl.fields) collectWireToDomainImports(f.type, imports, basePkg);
    return [
      `    private static ${pl.name} to${pl.name}(${pl.name}Response request, String at) {`,
      `        return new ${pl.name}(${args});`,
      `    }`,
      ``,
    ];
  });
}

function renderCtxFor(ctx: EnrichedBoundedContextIR, wctx: WorkflowCtx): JavaRenderContext {
  // `serviceReading` makes a `domain-service` call render as an INSTANCE call
  // against the injected bean field when the called op is reading-tier
  // (domain-services.md rev. 4) — a pure-service call resolves to `false` and
  // stays a static call, byte-identical.
  const serviceReading = (service: string, op: string): boolean =>
    serviceOpReadPorts(ctx, service, op).length > 0;
  return wctx.resourceClasses?.size
    ? { ...baseRenderCtx, serviceReading, resourceClasses: wctx.resourceClasses }
    : { ...baseRenderCtx, serviceReading };
}

/** The reading-tier domain services a workflow calls in its body — each is a
 *  `@Service` bean the workflow constructor-injects
 *  (domain-services.md rev. 4).  De-duplicated by service name, in first-call order; a PURE service
 *  call is a static call (no injection), so it never appears here.
 *
 *  Rides `walkWorkflowStmtExprsDeep` (M-T6.50 class, wave-2 packet 2.3) —
 *  see `staticServicesCalled` below for the bug this and its sibling shared
 *  (the hand-rolled traversal only recursed into `for-each` bodies, missing
 *  `if-let`, plus `exprChildren`'s own gaps). */
function readingServicesCalled(wf: WorkflowIR, ctx: EnrichedBoundedContextIR): string[] {
  return servicesCalled(wf.statements, ctx, "reading");
}

/** The STATIC (pure / mutating) domain services a workflow calls — a
 *  `callKind: "domain-service"` whose op declares NO read ports
 *  (domain-services.md rev. 4).  Rendered as a static `Service.op(...)` call, so
 *  the workflow file must import the service class (unlike a reading-tier call,
 *  which is an injected bean).  De-duplicated by service name, first-call order.
 *
 *  Rides `walkWorkflowStmtExprsDeep` (M-T6.50 class, wave-2 packet 2.3): the
 *  hand-rolled `walk`/`visit`/`workflowStmtExprs`/`exprChildren` cluster this
 *  and `readingServicesCalled` shared only recursed into `for-each` bodies —
 *  an `if-let` branch's domain-service call was never visited, so its class
 *  silently never imported, a Java compile failure (unresolved symbol) the
 *  moment a workflow calls a domain service from inside an `if-let`.
 *  `exprChildren`'s own gaps (missing `list`/`convert`/`match`/… — the same
 *  shape as `exprCallsDomainService` in `emit/entity.ts`) compounded it. */
function staticServicesCalled(wf: WorkflowIR, ctx: EnrichedBoundedContextIR): string[] {
  return servicesCalled(wf.statements, ctx, "static");
}

export function renderJavaWorkflows(
  ctx: EnrichedBoundedContextIR,
  wctx: WorkflowCtx,
  authed: boolean,
  sys?: SystemIR,
  /** Source-map (workflow-body statement regions) — allocated by
   *  the caller (`src/generator/java/index.ts`) ONLY when a recorder is
   *  present.  The merged `<Ctx>Workflows.java` service deliberately gets no
   *  whole-file region (a multi-workflow pool — see the call site's comment),
   *  so these fragment-only statement regions, one per workflow method body,
   *  are the only mapping that file gets. */
  opFragments?: OpFragment[],
  /** Deployable-wide request-component name lookup (F-026) -- springdoc's schema
   *  namespace is the whole document, so the collision set is decided across
   *  every hosted context by `emitProjectFromContexts`, not here. */
  reqNameFor: (owner: RequestComponentOwner) => string = (o) =>
    o.kind === "workflow" ? `${DOMAIN_NAMES.java.type(o.workflow)}Request` : "",
): Map<string, { category: "service" | "controller" | "request-dto"; content: string }> | null {
  // Only command-surfaced workflows get a service method + POST route.  An
  // event-triggered (saga) workflow is invoked by the in-process dispatcher,
  // never an inbound call, so emitting a Request/route with an event-typed
  // param is bogus — `workflowEmitsCommandRoute` is the shared facade rule
  // every other backend already honours (channels.md).  A reactor-only
  // context emits no workflow files.
  const cmdWorkflows = ctx.workflows.filter(workflowEmitsCommandRoute);
  if (cmdWorkflows.length === 0) return null;
  const out = new Map<
    string,
    { category: "service" | "controller" | "request-dto"; content: string }
  >();
  const imports = new Set<string>();
  // Declared record payloads this context's command-workflow params name (the
  // `create(c: FileClaim)` explicit-command form).  Nothing else in the java
  // project emits a record for one — a payload has no owning aggregate — so
  // both halves are emitted here: the WIRE record `<P>Response`, which the
  // Request DTO already references (`wireJavaType`'s `entity` arm renders
  // `<Name>Response`), and the DOMAIN record `<P>`, which the body's
  // `c.<field>()` reads are typed against (#2864 D7/T2).
  const payloads = workflowParamPayloads(ctx);
  const payloadNames = new Set(payloads.map((p) => p.name));
  const repoAggs = new Set<string>();
  // Reading-tier domain services any command-workflow calls — injected as
  // `@Service` beans (domain-services.md rev. 4).  First-call order,
  // deduped across workflows.
  const readingSvcs = new Set<string>();
  // STATIC (pure / mutating) domain services any command-workflow calls — a
  // static `Service.op(...)` call whose CLASS the workflow file must import
  // (domain-services.md rev. 4; the reading tier injects a bean instead).
  const staticSvcs = new Set<string>();
  // F58 — command-routed workflows that load-or-allocate a persisted saga row.
  // Each injects its Spring Data `<Wf>StateRepository` into this shared
  // `<Ctx>Workflows` bean; the packages come from `wctx` and are optional, so a
  // caller that wires none keeps the pre-F58 shape rather than emitting an
  // unresolvable import.
  const sagaWorkflows: WorkflowIR[] =
    wctx.statePkg && wctx.stateRepoPkg
      ? cmdWorkflows.filter((w) => !!commandCreateCorrelationParam(w))
      : [];
  const isSaga = new Set(sagaWorkflows.map((w) => w.name));
  const methods: string[] = [];
  // The step plans of the command bodies that send or step.
  const stepPlans: BodySteps[] = [];
  const noRecords: SentRecordResolver = () => undefined;
  // Any command workflow publishes (M-T4.3 item 6) ⇒ the service injects
  // Spring's `ApplicationEventPublisher`.
  let anyPublishes = false;

  // VO `<Vo>Request` records no aggregate package emits (collected per
  // workflow below, emitted once into this package after the loop).
  const localVoRequests = new Set<string>();
  for (const wf of cmdWorkflows) {
    const usesUser = workflowNeedsCurrentUser(wf, ctx);
    // The own-state receiver: the loaded saga row, whose fields are
    // package-private with record-style accessors — so READS go through the
    // accessor (`accessorProps`) and WRITES through the JavaBean setter, the
    // same seam `renderHandler` in dispatch.ts uses.
    const corrParam = isSaga.has(wf.name) ? commandCreateCorrelationParam(wf) : undefined;
    const wfRenderCtx = corrParam
      ? { ...renderCtxFor(ctx, wctx), thisName: "state", accessorProps: true }
      : renderCtxFor(ctx, wctx);
    for (const agg of reposUsed(wf, ctx)) repoAggs.add(agg);
    for (const s of readingServicesCalled(wf, ctx)) readingSvcs.add(s);
    for (const s of staticServicesCalled(wf, ctx)) staticSvcs.add(s);
    const reqType = `${DOMAIN_NAMES.java.type(wf.name)}Request`;
    // The PUBLISHED schema name.  The Java class name stays -- it is part of
    // the generated code's own API (the controller signature below binds it) --
    // so only the document-facing name diverges when it would collide (F-026).
    const publishedReqName = reqNameFor({ kind: "workflow", workflow: wf.name });
    // Request record over the workflow params (wire types in, parsed here).
    if (wf.params.length > 0) {
      const reqImports = new Set<string>();
      // The same wire-boundary refusal the create + operation bodies carry
      // (F23): a REQUIRED workflow param that arrives null — absent key or
      // explicit `null` — used to bind null and reach the workflow body, which
      // dereferenced it (`Cannot invoke "MoneyRequest.amount()" because
      // "request" is null` out of the generated `toMoney`) → 500, for a body
      // the published contract already marks required.  `@Valid` on the nested
      // record makes the walk DESCEND, and the controller's `@RequestBody`
      // carries `@Valid` so this lands in the advice's 422 arm.
      //
      // RS-26, on the workflow body: a required PRIMITIVE param is BOXED, the
      // way `dto.ts` boxes an operation's.  A primitive record component cannot
      // express absence — Jackson binds a missing `int qty` to `0` and a
      // missing `boolean flag` to `false` — so a command that omitted a
      // required field ran the workflow on a value the caller never sent, and
      // an explicit `null` reached the domain as a deserialization fault
      // instead of the 422 the published contract promises for it.  Boxing
      // gives `@NotNull` something to test; `@Valid` on the controller's
      // `@RequestBody` lands it in the advice's 422 arm.  (The create body is
      // the deliberate exception, not the model — it applies declared defaults,
      // so absence there means "the default", RS-6.)
      const components = wf.params.map((p) => {
        const required = p.type.kind !== "optional";
        const javaType = wireJavaType(
          required ? { kind: "optional", inner: p.type } : p.type,
          "Request",
        );
        const nested = bearsNestedRecord(p.type);
        // A reserved-word param mangles (`case_`) — the `request.<jid>()`
        // accessor below reads it — and keeps its wire key (`jsonProp`).
        return `${jsonProp(p.name, reqImports)}${required ? `@${NOT_NULL} ` : ""}${nested ? `@${VALID} ` : ""}${javaType} ${DOMAIN_NAMES.java.prop(p.name)}`;
      });
      // A VO-typed param's `<Vo>Request` record lives in an aggregate's
      // application package, not `domain.valueobjects.*` — import it
      // explicitly (the aggregate-create Request DTO is co-located with its
      // VO records, so it never needed this).  Dedup by import line.
      const voNames = referencedValueObjects(
        wf.params.map((p) => p.type),
        new Set<string>(),
      );
      for (const vo of [...voNames].sort()) {
        const voPkg = wctx.voRequestPkgOf?.(vo);
        if (voPkg && voPkg !== wctx.pkg) reqImports.add(`${voPkg}.${vo}Request`);
        // No aggregate package emits this VO's Request record (nothing but the
        // workflow carries the VO on its wire) — the workflows package must
        // emit it itself, or `MoneyRequest` is `cannot find symbol` in both the
        // request record and the `toMoney` mapper (corpus java leg,
        // `workflow-primitive-params`).
        else if (!voPkg) localVoRequests.add(vo);
      }
      out.set(`${reqType}.java`, {
        category: "request-dto",
        content: lines(
          `package ${wctx.pkg};`,
          ``,
          ...[...reqImports].sort().map((i) => `import ${i};`),
          reqImports.size > 0 ? `` : null,
          projectTypesImport(wctx.basePkg),
          projectTypesImport(wctx.basePkg),
          projectTypesImport(wctx.basePkg),
          ``,
          javaRecordSchemaAnnotation({
            name: publishedReqName !== reqType ? publishedReqName : undefined,
            required: requiredParams(wf.params),
          }),
          `public record ${reqType}(${components.join(", ")}) {`,
          `}`,
          ``,
        ),
      });
    }
    // Each param binds a method local named after it — inside a method that
    // also spells `request`, the saga row `state` / `__key`, the injected
    // repository / service fields its body dereferences, …  A param whose
    // host identifier lands in that set moves to a `_`-suffixed local
    // (`javaLocals`); the wire accessor `request.<name>()` and the Request
    // record component keep the `.ddd` spelling, and body refs follow the
    // local through `paramExpr`.  Identity for every non-colliding name.
    const methodNames = [
      ...workflowBodyDerefNames([wf.statements], wf.savesAtExit, ctx),
      ...(corrParam ? ["__key", "state", stateRepoField(wf)] : []),
      ...(usesUser && authed ? ["currentUser", "currentUserAccessor"] : []),
    ];
    const paramLocals = javaLocals(
      wf.params.map((p) => p.name),
      new Set(["request", ...methodNames]),
    );
    // The body's own `let` / repo / for-each bindings are locals of the SAME
    // method: moved off its names — the `request` parameter (when the method
    // takes one), the param locals bound above, and everything else in
    // `methodNames` — by `withLetLocals` (identity when nothing collides).
    const bodyRenderCtx: JavaRenderContext = withLetLocals(
      {
        ...wfRenderCtx,
        paramExpr: (n) => paramLocals.get(n),
        unionPkgOf: domainServiceUnionPkgOf(ctx, wctx.domainServicePkg, wctx.entityPkgOf),
      },
      namesBound([wf.statements]),
      new Set([
        ...(wf.params.length > 0 ? ["request"] : []),
        ...methodNames,
        ...paramLocals.values(),
      ]),
    );
    const paramLets = wf.params.map((p) => {
      collectWireToDomainImports(p.type, imports, wctx.basePkg);
      return `            var ${localOf(paramLocals, p.name)} = ${wireToDomain(p.type, `request.${DOMAIN_NAMES.java.prop(p.name)}()`, `/${p.name}`, payloadNames)};`;
    });
    // Chunked (one lines-array per top-level statement) rather than the
    // pre-flattened `renderWorkflowStmts` — byte-identical either way
    // (`renderWorkflowStmts` IS `chunks.flat()` by construction), but the
    // per-chunk list lets us surface per-statement sub-regions to the caller
    // that owns the recorder + this file's final content (source-map).
    // No re-indent transform sits between here and the final
    // file, so the chunk texts collected here are already the exact text
    // that lands in `<Ctx>Workflows.java`.
    // M-T4.3 item 6: the command path PUBLISHES what it raises.  It used to
    // drop both halves — aggregate events were never `pullEvents()`-drained
    // after the saves, and a workflow-level `emit` was only constructed and
    // logged — so no reactor ever saw a workflow-raised event on java.  Each
    // save is now followed by publishing its drained events, and the body's
    // `emit`s collect into `__events`, published after the exit saves.  The
    // method is `@Transactional` when the workflow runs in a transaction, so the
    // reactors (AFTER_COMMIT, or at once outside a transaction) run after
    // the commit and a rollback discards them.
    const publishes = workflowPublishes(wf);
    if (publishes) anyPublishes = true;
    const wfEmits = workflowEmits(wf.statements).length > 0;
    const steps = bodySteps(
      wf,
      wf.statements,
      bodyIsolation({ kind: "workflow", wf }, ctx, sys).holdsTransaction,
    );
    if (steps) stepPlans.push(steps);
    const bodyChunks = renderWorkflowStmtChunks(
      wf.statements,
      javaWorkflowStmtTarget(
        ctx,
        bodyRenderCtx,
        wfEmits ? "__events" : undefined,
        collectUnionFindLets(wf.statements),
        corrParam ? wf.correlationField : undefined,
        publishes ? WORKFLOW_PUBLISHER : undefined,
        writeScopeContext(wf.statements, ctx),
        authed ? authPkg(wctx.basePkg) : undefined,
        steps && {
          workflow: wf.name,
          plan: steps.plan,
          records: wctx.sentRecord ?? noRecords,
        },
      ),
      "            ",
      wf.savesAtExit,
    );
    const bodyLines = bodyChunks.flat();
    if (opFragments) {
      const chunkTexts = bodyChunks.map((ls) => ls.join("\n"));
      if (chunkTexts.length > 0) {
        opFragments.push({
          fragmentText: chunkTexts.join("\n"),
          subRegions: statementSubRegions(wf.statements, chunkTexts, `${ctx.name}.${wf.name}`),
        });
      }
    }
    // Load-or-allocate the correlation row, keyed by the create param that
    // name-matches the correlation field.  The param locals (`paramLets`) are
    // already bound above, so the key is the domain-typed local itself.
    const stateLoad = corrParam
      ? [
          `            var __key = ${localOf(paramLocals, corrParam.name)};`,
          `            var state = ${stateRepoField(wf)}.findById(__key).orElseGet(() -> ${workflowStateClass(wf)}._allocate(__key));`,
        ]
      : [];
    const eventsDecl = wfEmits
      ? [
          `            var __events = new java.util.ArrayList<${kernelPkg(wctx.basePkg)}.DomainEvent>();`,
        ]
      : [];
    const eventsPublish = wfEmits
      ? [
          `            for (var __ev : __events) {`,
          `                CatalogLog.event(${javaLogEvent("eventDispatched")}, "event_type", __ev.getClass().getSimpleName());`,
          `                ${WORKFLOW_PUBLISHER}.publishEvent(__ev);`,
          `            }`,
        ]
      : [];
    // Persist the row (a fresh allocation, or a `this.<stateField>` write) so a
    // later `on` reactor for the same key routes instead of dropping the event.
    const stateSave = corrParam ? [`            ${stateRepoField(wf)}.save(state);`] : [];
    // A workflow that pins an isolation level (`transactional(<level>)`, or
    // its state dataSource's `isolationLevel:`) carries it on its method's
    // `@Transactional` — parity with the .NET
    // BeginTransactionAsync(IsolationLevel.X) path.
    const isolation = bodyIsolation({ kind: "workflow", wf }, ctx, sys).level;
    // `create(…): T { … return <expr> }` — the method returns the WIRE value
    // (an id's raw `value()`), read inside the workflow's transaction boundary
    // and handed back after it commits.  No result keeps `void`.
    const result = commandCreateResult(wf);
    const er = commandCreateEntryResult(wf);
    const selfResult = isWorkflowSelfType(wf, result?.type);
    const resultLines =
      er && result?.type.kind === "union"
        ? [
            `            ${entryUnionJava(result.type)} workflowResult = null;`,
            ...entryResultJavaLines(
              er,
              result.type,
              (e) => renderJavaExpr(e, bodyRenderCtx),
              (n) => boundLocal(bodyRenderCtx, n),
              (u, tag) => {
                const pkg = bodyRenderCtx.unionPkgOf?.(u);
                return pkg ? javaRef(pkg, `${u}_${tag}`) : `${u}_${tag}`;
              },
              ctx,
              "            ",
              "workflowResult",
              undefined,
              repoField,
            ),
          ]
        : selfResult
          ? [
              `            var workflowResult = new ${SCHEMA_NAMES.instanceResponse(wf.name)}(${(
                wf.instanceWireShape ?? []
              )
                .map((f) => domainToWire(f.type, `state.${DOMAIN_NAMES.java.prop(f.name)}()`))
                .join(", ")});`,
            ]
          : result
            ? [
                `            var workflowResult = ${renderJavaExpr(result.value, wfRenderCtx)}${result.type.kind === "id" ? ".value()" : ""};`,
              ]
            : [];
    if (er && result?.type.kind === "union") {
      for (const f of entryUnionFiles(result.type, ctx, wctx.pkg, wctx.basePkg)) {
        out.set(f.name, { category: "request-dto", content: f.content });
      }
      const split = opUnionResponses(result.type.variants, ctx);
      for (const f of renderJavaUnionDocFiles(split, wctx.pkg, wctx.basePkg)) {
        out.set(`${f.name}.java`, { category: "request-dto", content: f.content });
      }
    }
    const errTest =
      er && result?.type.kind === "union"
        ? entryErrorTestJava(er, result.type, "workflowResult")
        : undefined;
    const resultJava =
      er && result?.type.kind === "union"
        ? entryUnionJava(result.type)
        : selfResult
          ? SCHEMA_NAMES.instanceResponse(wf.name)
          : result
            ? workflowResultWireRef(result.type)
            : "void";
    // The transaction boundary is the plan's: a workflow that runs in a
    // transaction is one `@Transactional` method (pinning its isolation level
    // when it has one); any other commits each repository save on its own, so
    // a later failure keeps the rows saved before it.
    methods.push(
      ...(workflowRunsInTransaction(wf, ctx)
        ? [
            isolation
              ? `    @Transactional(isolation = ${ISOLATION}.${javaIsolation(isolation)})`
              : `    @Transactional`,
          ]
        : []),
      `    public ${resultJava} ${DOMAIN_NAMES.java.stem(wf.name)}(${wf.params.length > 0 ? `${reqType} request` : ""}) {`,
      // The undos of the steps that have committed, run newest first when a
      // later statement fails.
      ...(steps?.hasUndo
        ? [`        var ${UNDO_LIST} = new java.util.ArrayList<${UNDO_ENTRY}>();`]
        : []),
      // A workflow is a per-dispatch boundary: run it in a child execution frame
      // (fresh scope_id, parent_id ← the request's root scope) so its audit /
      // provenance rows record their call-structure position.
      `        try (var _ = RequestContext.openChild()) {`,
      ...(usesUser && authed ? [`            var currentUser = currentUserAccessor.user();`] : []),
      // Workflow narrative — `workflow_started` at method entry; shared catalog
      // identity (field `workflow`) across every backend.
      `            CatalogLog.event(${javaLogEvent("workflowStarted")}, "workflow", ${JSON.stringify(wf.name)});`,
      ...paramLets,
      ...stateLoad,
      ...eventsDecl,
      ...bodyLines,
      ...renderPostBody(workflowPostBody(wf, ctx), {
        exitSaves: (st: { saves: readonly SaveEntry[] }) =>
          st.saves.flatMap((s) => [
            `            ${repoField(s.aggName)}.save(${boundLocal(bodyRenderCtx, s.name)});`,
            `            ${javaPublishDrained(
              boundLocal(bodyRenderCtx, s.name),
              WORKFLOW_PUBLISHER,
              ctx.aggregates.find((a) => a.name === s.aggName),
              authed ? authPkg(wctx.basePkg) : undefined,
            )}`,
          ]),
        // An audited call writes its own row.
        auditFlush: () => [],
        stateRowSave: () => stateSave,
        // A repository's save flushes its aggregate's provenance lineage.
        provenanceFlush: () => [],
        // The durable outbox's plain `@EventListener` records the row inside
        // the transaction the method runs in.
        durableCapture: () => [],
        result: () => resultLines,
        // The `@Transactional` boundary commits at the method's exit; an error
        // answer marks it rollback-only, so every write it made is discarded
        // and the events it published reach no AFTER_COMMIT listener.
        commit: (st) =>
          st.entry && errTest
            ? [
                `            if (${errTest}) ${TX_ASPECT}.currentTransactionStatus().setRollbackOnly();`,
              ]
            : [],
        // AFTER_COMMIT listeners deliver the drained aggregate events.
        aggregateEventsFlush: () => [],
        entryErrorAnswer: () =>
          errTest ? [`            if (${errTest}) return workflowResult;`] : [],
        emitDispatch: () => eventsPublish,
      }),
      // `workflow_completed` on the success tail — a thrown guard / domain
      // exception short-circuits before reaching here.
      `            CatalogLog.event(${javaLogEvent("workflowCompleted")}, "workflow", ${JSON.stringify(wf.name)});`,
      ...(result ? [`            return workflowResult;`] : []),
      // The TERMINAL event of a FAILED run.  Without it a workflow that threw
      // logged `workflow_started` and then nothing at all, so "started but
      // never finished" was indistinguishable from "still running" in the log
      // stream and every started/completed pairing leaked one row per failure.
      // Rides the existing try-with-resources (the child execution frame), so
      // the body needs no re-indent and the frame still closes on the way out;
      // the exception is re-thrown unchanged, leaving the @ControllerAdvice
      // status mapping exactly as it was.
      `        } catch (RuntimeException __e) {`,
      ...(steps?.hasUndo
        ? [`            ${STEPS_FIELD}.runUndos(${JSON.stringify(wf.name)}, ${UNDO_LIST});`]
        : []),
      `            CatalogLog.event(${javaLogEvent("workflowFailed")}, "workflow", ${JSON.stringify(wf.name)}, "error", String.valueOf(__e.getMessage()));`,
      `            throw __e;`,
      `        }`,
      `    }`,
      ``,
    );
    // Workflow `function` helpers — `private` methods on this shared
    // `<Ctx>Workflows` bean, scoped by workflow (two workflows share the class).
    // Pure over params (validator-guaranteed), so the body renders with the
    // ordinary workflow render context.  Both the expression form and the pure
    // block form (domain-services.md rev. 4) are supported.
    for (const fn of wf.functions ?? []) {
      const params = fn.params
        .map((p) => `${renderJavaType(p.type)} ${DOMAIN_NAMES.java.binding(p.name)}`)
        .join(", ");
      const name = workflowFnCamel(wf.name, fn.name);
      // The params are method locals a body lambda may not redeclare.
      const fnCtx = withLambdaScope(
        renderCtxFor(ctx, wctx),
        fn.params.map((p) => DOMAIN_NAMES.java.binding(p.name)),
      );
      const bodyLine =
        "expr" in fn.body
          ? `        return ${renderJavaExpr(fn.body.expr, fnCtx)};`
          : renderJavaStatements(fn.body.stmts, fnCtx);
      methods.push(
        `    private ${renderJavaType(fn.returnType)} ${name}(${params}) {`,
        bodyLine,
        `    }`,
        ``,
      );
    }
  }
  while (methods[methods.length - 1] === "") methods.pop();

  // The payload record pair, one file each, in this same
  // `application.workflows` package so the Request DTO and the service body
  // resolve both unqualified.
  for (const pl of payloads) {
    const wireImports = new Set<string>();
    // The record is bound from the request body (`@Valid` on the enclosing
    // param), so its members take the workflow body's own rules: a required
    // member is `@NotNull`, a required PRIMITIVE is boxed so its absence is
    // visible (RS-26), and a nested record is `@Valid`.  Without them a
    // missing `c.amount` reached `WireFormatException.money(null, …)` and
    // answered "Invalid decimal: null" instead of the required-field refusal
    // every other backend sends at `/c/amount`.
    const wireComponents = pl.fields.map((f) => {
      const required = !f.optional && f.type.kind !== "optional";
      const javaType = wireJavaType(
        required ? { kind: "optional", inner: f.type } : effType(f.type, !!f.optional),
        "Request",
      );
      const nested = bearsNestedRecord(f.type);
      return `${required ? `@${NOT_NULL} ` : ""}${nested ? `@${VALID} ` : ""}${javaType} ${f.name}`;
    });
    // A VO field's `<Vo>Request` record lives in an aggregate's application
    // package, not `domain.valueobjects.*` — import it explicitly, exactly as
    // the workflow Request DTO above does for a VO-typed param.
    const plVoNames = referencedValueObjects(
      pl.fields.map((f) => f.type),
      new Set<string>(),
    );
    for (const vo of [...plVoNames].sort()) {
      const voPkg = wctx.voRequestPkgOf?.(vo);
      if (voPkg && voPkg !== wctx.pkg) wireImports.add(`${voPkg}.${vo}Request`);
    }
    out.set(`${pl.name}Response.java`, {
      category: "request-dto",
      content: lines(
        `package ${wctx.pkg};`,
        ``,
        ...[...wireImports].sort().map((i) => `import ${i};`),
        wireImports.size > 0 ? `` : null,
        projectTypesImport(wctx.basePkg),
        projectTypesImport(wctx.basePkg),
        projectTypesImport(wctx.basePkg),
        ``,
        javaRecordSchemaAnnotation({
          required: pl.fields
            .filter((f) => !f.optional && f.type.kind !== "optional")
            .map((f) => f.name),
        }),
        `public record ${pl.name}Response(${wireComponents.join(", ")}) {`,
        `}`,
        ``,
      ),
    });
    // This record declares DOMAIN types (their imports derive from the type
    // renderer's markers), but NOT the `WireFormatException` the CONVERSION
    // uses (the mapper lives in the service, which imports it there).
    const domainComponents = pl.fields.map(
      (f) => `${renderJavaType(effType(f.type, !!f.optional))} ${f.name}`,
    );
    out.set(`${pl.name}.java`, {
      category: "request-dto",
      content: lines(
        `package ${wctx.pkg};`,
        ``,
        projectTypesImport(wctx.basePkg),
        projectTypesImport(wctx.basePkg),
        projectTypesImport(wctx.basePkg),
        ``,
        `public record ${pl.name}(${domainComponents.join(", ")}) {`,
        `}`,
        ``,
      ),
    });
  }

  // `to<Vo>(...)` mappers for VO-typed params (parity with the per-aggregate
  // service).  Their `<Vo>Request` parameter type lives in an aggregate's
  // application package → import it the same way the Request DTO does.
  if (localVoRequests.size > 0) {
    // Close over nested VOs the same way `dto.ts` does for an aggregate.
    const voLookup = new Map(ctx.valueObjects.map((v) => [v.name, v.fields] as const));
    const queue = [...localVoRequests];
    while (queue.length > 0) {
      const vo = queue.pop()!;
      for (const nested of referencedValueObjects(
        (voLookup.get(vo) ?? []).map((f) => f.type),
        new Set<string>(),
      )) {
        if (!localVoRequests.has(nested) && !wctx.voRequestPkgOf?.(nested)) {
          localVoRequests.add(nested);
          queue.push(nested);
        }
      }
    }
    for (const vo of [...localVoRequests].sort()) {
      const rec = voRecord(vo, voLookup.get(vo) ?? [], "Request", wctx.pkg, wctx.basePkg);
      out.set(rec.name, { category: "request-dto", content: rec.content });
    }
  }
  const voMappers = workflowVoMappers(ctx, cmdWorkflows, imports, wctx.basePkg);
  // `to<Payload>(...)` mappers for payload-typed params — the same seam, for
  // the record the workflow explicit-command form names.  Both the wire
  // record and the domain record live in THIS package (nothing else emits
  // either), so neither needs an import.
  voMappers.push(...workflowPayloadMappers(payloads, imports, wctx.basePkg));
  while (voMappers[voMappers.length - 1] === "") voMappers.pop();
  const voReqNames = new Set<string>();
  referencedValueObjects([...workflowParamTypeSeeds(cmdWorkflows, ctx)], voReqNames);
  for (const vo of [...voReqNames].sort()) {
    const voPkg = wctx.voRequestPkgOf?.(vo);
    if (voPkg && voPkg !== wctx.pkg) imports.add(`${voPkg}.${vo}Request`);
  }

  const repoFields = [...repoAggs].sort();
  const anyUser = authed && cmdWorkflows.some((wf) => workflowNeedsCurrentUser(wf, ctx));
  const hasEmit = cmdWorkflows.some((wf) => workflowEmits(wf.statements).length > 0);
  const serviceName = `${ctx.name}Workflows`;
  // Injected reading-tier service beans (domain-services.md rev. 4): field name
  // `lowerFirst(service)` — the SAME var the `domain-service` call arm renders
  // an instance call against (`registration.isEmailAvailable(...)`).
  const readingServices = [...readingSvcs].sort();
  const stepDeps = stepDependencies(stepPlans, wctx.sentRecord ?? noRecords);
  const ctorParams = [
    ...(anyPublishes ? [`${APP_EVENT_PUBLISHER} ${WORKFLOW_PUBLISHER}`] : []),
    ...repoFields.map((a) => `${a}Repository ${repoField(a)}`),
    ...sagaWorkflows.map((wf) => `${workflowStateClass(wf)}Repository ${stateRepoField(wf)}`),
    ...readingServices.map((s) => `${s} ${DOMAIN_NAMES.java.stem(s)}`),
    ...(anyUser ? [`CurrentUserAccessor currentUserAccessor`] : []),
    ...stepDeps.map((d) => `${d.type} ${d.field}`),
  ].join(", ");
  out.set(`${serviceName}.java`, {
    category: "service",
    content: lines(
      `package ${wctx.pkg};`,
      ``,
      ...[...imports].sort().map((i) => `import ${i};`),
      imports.size > 0 ? `` : null,
      `import org.springframework.stereotype.Service;`,
      `import org.springframework.transaction.annotation.Transactional;`,
      ``,
      ...repoFields.flatMap((a) => {
        const entityPkg = wctx.entityPkgOf(a);
        const repoPkg = wctx.repoPkgOf(a);
        return [
          entityPkg !== wctx.pkg ? `import ${entityPkg}.${a};` : null,
          repoPkg !== wctx.pkg ? `import ${repoPkg}.${a}Repository;` : null,
        ].filter((l): l is string => l !== null);
      }),
      ...sagaWorkflows.flatMap((wf) => [
        `import ${wctx.statePkg}.${workflowStateClass(wf)};`,
        `import ${wctx.stateRepoPkg}.${workflowStateClass(wf)}Repository;`,
      ]),
      anyUser ? `import ${authPkg(wctx.basePkg)}.CurrentUserAccessor;` : null,
      anyUser ? `import ${authPkg(wctx.basePkg)}.User;` : null,
      stepPlans.length > 0 ? `import ${configPkg(wctx.basePkg)}.${STEPS_CLASS};` : null,
      // The `.*` import covers BOTH resource-client classes and the typed
      // in-system api client, which share the resources package.  The
      // `resourceClasses.size` half is not sufficient on its own: an api-bound
      // resource has no `storage`, so it never reaches a ResourceAdapter and
      // never lands in `resourceClasses` — without the second disjunct the
      // emitted workflow references `ApiClients` with no import at all.
      (wctx.resourceClasses?.size || wctx.usesRemoteApiOp) &&
        wctx.resourcesPkg &&
        wctx.resourcesPkg !== wctx.pkg
        ? `import ${wctx.resourcesPkg}.*;`
        : null,
      hasEmit ? projectTypesImport(wctx.basePkg) : null,
      // Reading-tier domain-service beans the workflow injects (rev. 4) — import
      // from the domain-services package when it differs from this one.
      ...(wctx.domainServicePkg && wctx.domainServicePkg !== wctx.pkg
        ? readingServices.map((s) => `import ${wctx.domainServicePkg}.${s};`)
        : []),
      // Static (pure / mutating) domain-service classes the workflow calls
      // (`Transfer.run(...)`) — imported by class so the static reference
      // resolves (domain-services.md rev. 4, the `mutating` tier).
      ...(wctx.domainServicePkg && wctx.domainServicePkg !== wctx.pkg
        ? [...staticSvcs].sort().map((s) => `import ${wctx.domainServicePkg}.${s};`)
        : []),
      // CatalogLog is always referenced now (workflow_started/completed on every
      // command-workflow method), not only when the body emits a domain event.
      `import ${configPkg(wctx.basePkg)}.CatalogLog;`,
      // RequestContext.openChild() opens the per-dispatch child frame on every
      // command-workflow method.
      `import ${configPkg(wctx.basePkg)}.RequestContext;`,
      `import ${kernelPkg(wctx.basePkg)}.*;`,
      projectTypesImport(wctx.basePkg),
      projectTypesImport(wctx.basePkg),
      projectTypesImport(wctx.basePkg),
      ``,
      `@Service`,
      `public class ${serviceName} {`,
      anyPublishes ? `    private final ${APP_EVENT_PUBLISHER} ${WORKFLOW_PUBLISHER};` : null,
      ...repoFields.map((a) => `    private final ${a}Repository ${repoField(a)};`),
      ...sagaWorkflows.map(
        (wf) => `    private final ${workflowStateClass(wf)}Repository ${stateRepoField(wf)};`,
      ),
      ...readingServices.map((s) => `    private final ${s} ${DOMAIN_NAMES.java.stem(s)};`),
      anyUser ? `    private final CurrentUserAccessor currentUserAccessor;` : null,
      ...stepDeps.map((d) => `    private final ${d.type} ${d.field};`),
      ``,
      `    public ${serviceName}(${ctorParams}) {`,
      anyPublishes ? `        this.${WORKFLOW_PUBLISHER} = ${WORKFLOW_PUBLISHER};` : null,
      ...repoFields.map((a) => `        this.${repoField(a)} = ${repoField(a)};`),
      ...sagaWorkflows.map((wf) => `        this.${stateRepoField(wf)} = ${stateRepoField(wf)};`),
      ...readingServices.map(
        (s) => `        this.${DOMAIN_NAMES.java.stem(s)} = ${DOMAIN_NAMES.java.stem(s)};`,
      ),
      anyUser ? `        this.currentUserAccessor = currentUserAccessor;` : null,
      ...stepDeps.map((d) => `        this.${d.field} = ${d.field};`),
      `    }`,
      ``,
      ...methods,
      ...(voMappers.length > 0 ? [``, ...voMappers] : []),
      `}`,
      ``,
    ),
  });

  // A `create(…): T` route answers 200 with the value (springdoc infers the 200
  // + its schema from the return type).  A bare `String` is pre-serialised to a
  // JSON string: `StringHttpMessageConverter` would otherwise write it raw as
  // text/plain — the same M-T6.73 fix the explicit-handler routes carry.
  let ctlJson = false;
  const routes = cmdWorkflows.flatMap((wf) => {
    // The mapping plus its OpenAPI metadata (openapi-docs.ts).
    const mapping = [
      `    @PostMapping("/${snake(wf.name)}")`,
      ...javaWorkflowCommandDoc(
        wf,
        ctx,
        wctx.basePkg,
        wctx.pkg,
        reqNameFor({ kind: "workflow", workflow: wf.name }),
      ),
    ];
    const arg = wf.params.length > 0 ? "request" : "";
    const sig =
      wf.params.length > 0
        ? `@Valid @RequestBody ${DOMAIN_NAMES.java.type(wf.name)}Request request`
        : EMPTY_COMMAND_BODY_PARAM;
    const call = `workflows.${DOMAIN_NAMES.java.stem(wf.name)}(${arg})`;
    const result = commandCreateResult(wf);
    if (!result) {
      return [
        ...mapping,
        `    @ResponseStatus(HttpStatus.NO_CONTENT)`,
        `    public void ${DOMAIN_NAMES.java.stem(wf.name)}(${sig}) {`,
        `        ${call};`,
        `    }`,
        ``,
      ];
    }
    const er = commandCreateEntryResult(wf);
    if (er && result.type.kind === "union") {
      return [
        ...mapping,
        `    public ${RESPONSE_ENTITY}<?> ${DOMAIN_NAMES.java.stem(wf.name)}(${sig}) {`,
        `        var result = ${call};`,
        ...entryControllerJava(er, result.type, ctx, "result", "        ", {
          problemDetail: PROBLEM_DETAIL,
          uri: URI_REF,
          mediaType: MEDIA_TYPE,
          responseEntity: RESPONSE_ENTITY,
        }),
        `    }`,
        ``,
      ];
    }
    if (isWorkflowSelfType(wf, result.type)) {
      return [
        ...mapping,
        `    public ${SCHEMA_NAMES.instanceResponse(wf.name)} ${DOMAIN_NAMES.java.stem(wf.name)}(${sig}) {`,
        `        return ${call};`,
        `    }`,
        ``,
      ];
    }
    const wire = workflowResultWireJava(result.type);
    if (wire === "String") {
      ctlJson = true;
      return [
        ...mapping,
        `    public ${RESPONSE_ENTITY}<String> ${DOMAIN_NAMES.java.stem(wf.name)}(${sig}) {`,
        `        return ${RESPONSE_ENTITY}.ok().contentType(${MEDIA_TYPE}.APPLICATION_JSON)`,
        `            .body(JSON.writeValueAsString(${call}));`,
        `    }`,
        ``,
      ];
    }
    return [
      ...mapping,
      `    public ${workflowResultWireRef(result.type)} ${DOMAIN_NAMES.java.stem(wf.name)}(${sig}) {`,
      `        return ${call};`,
      `    }`,
      ``,
    ];
  });
  while (routes[routes.length - 1] === "") routes.pop();
  // A workflow param bearing a rule-carrying value object is judged at the
  // wire, like an operation param: its `<Wf>Validator` runs at `@Valid`.
  const wfValidators = renderJavaWorkflowValidators(
    cmdWorkflows,
    valueObjectPool(ctx),
    wctx.pkg,
    wctx.basePkg,
    (vo) => wctx.voRequestPkgOf?.(vo),
  );
  for (const v of wfValidators)
    out.set(`${v.className}.java`, { category: "service", content: v.content });
  const binderTargets = wfValidators.filter((v) =>
    cmdWorkflows.some((wf) => `${DOMAIN_NAMES.java.type(wf.name)}Request` === v.requestType),
  );
  const initBinder =
    binderTargets.length > 0
      ? [
          `    @InitBinder`,
          `    void initBinder(${javaRef("org.springframework.web.bind", "WebDataBinder")} binder) {`,
          `        var target = binder.getTarget();`,
          ...binderTargets.map(
            (v) =>
              `        if (target instanceof ${v.requestType}) binder.addValidators(new ${v.className}());`,
          ),
          `    }`,
          ``,
        ]
      : [];
  out.set(`${ctx.name}WorkflowsController.java`, {
    category: "controller",
    content: lines(
      `package ${wctx.controllerPkg};`,
      ``,
      `import jakarta.validation.Valid;`,
      `import org.springframework.http.HttpStatus;`,
      `import org.springframework.web.bind.annotation.*;`,
      ``,
      `import ${wctx.pkg}.*;`,
      ``,
      `@RestController`,
      `@RequestMapping("${wctx.routePrefix ?? ""}/workflows")`,
      `public class ${ctx.name}WorkflowsController {`,
      ...(ctlJson
        ? [
            `    private static final ${JSON_MAPPER} JSON = ${JSON_MAPPER}.builder().findAndAddModules().build();`,
          ]
        : []),
      `    private final ${serviceName} workflows;`,
      ``,
      `    public ${ctx.name}WorkflowsController(${serviceName} workflows) {`,
      `        this.workflows = workflows;`,
      `    }`,
      ``,
      ...initBinder,
      ...routes,
      `}`,
      ``,
    ),
  });

  return out;
}

/** The Java type a workflow route's declared result crosses the wire as — an
 *  id's raw `value` type, else the scalar itself.  Only the kinds phase ④
 *  admits (`loom.workflow-return-type-unsupported`) reach here. */
function workflowResultWireJava(t: TypeIR): string {
  return t.kind === "id" ? javaValueTypeForId() : renderJavaType(t);
}

/** `workflowResultWireJava` as it is spelled in a compilation unit: a `UUID`
 *  goes through its `ref()` so the unit's import is derived, not predicated. */
function workflowResultWireRef(t: TypeIR): string {
  const wire = workflowResultWireJava(t);
  return wire === "UUID" ? `${J.UUID}` : wire;
}
