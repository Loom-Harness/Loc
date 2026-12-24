// The generated wrapper around a hand-written (`extern`) command / query
// handler, rendered from the plan fact `handlerHatch` (D-HATCH-CONTRACT).
//
// The plan decides the steps, the request the body receives and the context
// surface it reaches; this file only spells them in Spring / Java:
//
//   `<Handler>Handler`  the @Service the controller and the command bus call:
//                       gates, the unit of work (a transaction taken from the
//                       `PlatformTransactionManager` for a command handler,
//                       none for a query handler), the call as
//                       `(request, ctx)`, commit, then the events
//   `<Handler>Ctx`      the per-call context value the hand-written body gets
//   `<Handler>Input`    the request value, for a handler that declares plain
//                       parameters (a record handler takes its record)
//
// The `requires` gates render through the workflow statement target the
// bodied handlers use, and the log event and span around the call go by the
// hatch's owner key.

import type { HandlerHatch } from "../../ir/plan/handler-hatch.js";
import type {
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  ParamIR,
  QueryHandlerIR,
} from "../../ir/types/loom-ir.js";
import { writeScopeContext } from "../../ir/util/write-scope-guards.js";
import { lines } from "../../util/code-builder.js";
import { JAVA_IMPORTS, javaProjectRef, javaRef } from "../_imports/java.js";
import { javaLogEvent } from "../_obs/render-java.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { collectUnionFindLets, renderWorkflowStmtChunks } from "../_workflow/stmt-target.js";
import { javaWorkflowStmtTarget, repoField } from "./emit/workflow.js";
import { javaEventRef } from "./java-symbols.js";
import { kernelPkg, projectTypesImport } from "./layout.js";
import { type JavaRenderContext, renderJavaType } from "./render-expr.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The wildcard domain imports every extern-handler file needs (params /
 *  returns resolve through the domain packages). */
export const externDomainImports = (basePkg: string): string[] => [
  `import ${kernelPkg(basePkg)}.*;`,
  projectTypesImport(basePkg),
  projectTypesImport(basePkg),
  projectTypesImport(basePkg),
];

/** `<Handler>Ctx`, the context value the hand-written body receives. */
export const javaHatchCtxName = (h: Handler): string => `${DOMAIN_NAMES.java.type(h.name)}Ctx`;

/** `<Handler>Repositories`, the value `ctx.repositories()` answers: one member per
 *  repository of the context. */
export const javaHatchReposName = (h: Handler): string =>
  `${DOMAIN_NAMES.java.type(h.name)}Repositories`;

/** The Java type of the body's first argument: the declared request record
 *  when the handler is its one catcher (the bus entry's record class), else a
 *  generated `<Handler>Input` over the record's fields or the parameters. */
export function javaHatchRequestType(h: Handler, hatch: HandlerHatch): string {
  return hatch.record ? hatch.record.record : `${DOMAIN_NAMES.java.type(h.name)}Input`;
}

/** `<Handler>Input.java`: the request value of a handler whose request is not a
 *  dispatched record. */
export function renderHatchInput(
  h: Handler,
  hatch: HandlerHatch,
  /** The flat request fields, as the route builds the request from. */
  params: readonly ParamIR[],
  basePkg: string,
  appPkg: string,
): string | undefined {
  if (hatch.record) return undefined;
  const fields = params
    .map((f) => `${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)}`)
    .join(", ");
  return lines(
    `package ${appPkg};`,
    ``,
    ...externDomainImports(basePkg),
    ``,
    `/** What the hand-written \`${h.name}\` body receives as its request. */`,
    `public record ${javaHatchRequestType(h, hatch)}(${fields}) {}`,
    ``,
  );
}

/** The record component a repository sits under on `ctx.repositories()`. */
const repoComponent = (repoName: string): string =>
  DOMAIN_NAMES.java.prop(DOMAIN_NAMES.java.stem(repoName));

/** `<Handler>Repositories.java`: the context's repositories, one member per
 *  repository, named by the repository. */
export function renderHatchRepositories(h: Handler, hatch: HandlerHatch, appPkg: string): string {
  const members = hatch.ctx.repositories.map(
    (r) => `${javaProjectRef(`${r.aggName}Repository`)} ${repoComponent(r.repoName)}`,
  );
  return lines(
    `package ${appPkg};`,
    ``,
    JAVA_IMPORTS,
    ``,
    `/** The repositories \`${h.name}\` reaches, on its unit of work. */`,
    `public record ${javaHatchReposName(h)}(${members.join(", ")}) {}`,
    ``,
  );
}

/** `<Handler>Ctx.java`: the per-call value the hand-written body reaches the
 *  context's repositories, its event sink and (when the plan says so) the
 *  caller through. */
export function renderHatchCtx(h: Handler, hatch: HandlerHatch, appPkg: string): string {
  const name = javaHatchCtxName(h);
  const event = javaEventRef("DomainEvent");
  const user = javaProjectRef("User");
  const repos = javaHatchReposName(h);
  const consumer = javaRef("java.util.function", "Consumer");
  return lines(
    `package ${appPkg};`,
    ``,
    JAVA_IMPORTS,
    ``,
    `/** What the hand-written \`${h.name}\` body reaches: this context's repositories (on the`,
    ` *  handler's unit of work), \`emit\` for its events${hatch.ctx.principal ? ", and the caller" : ""}. */`,
    `public final class ${name} {`,
    `    private final ${repos} repositories;`,
    `    private final ${consumer}<${event}> events;`,
    hatch.ctx.principal ? `    private final ${user} currentUser;` : null,
    ``,
    `    public ${name}(${repos} repositories, ${consumer}<${event}> events${hatch.ctx.principal ? `, ${user} currentUser` : ""}) {`,
    `        this.repositories = repositories;`,
    `        this.events = events;`,
    hatch.ctx.principal ? `        this.currentUser = currentUser;` : null,
    `    }`,
    ``,
    `    /** The context's repositories, by repository name. */`,
    `    public ${repos} repositories() {`,
    `        return repositories;`,
    `    }`,
    ``,
    `    /** Raises one of this context's events; it is dispatched once the unit of work`,
    `     *  has committed. */`,
    `    public void emit(${event} event) {`,
    `        events.accept(event);`,
    `    }`,
    ...(hatch.ctx.principal
      ? [
          ``,
          `    /** The caller. */`,
          `    public ${user} currentUser() {`,
          `        return currentUser;`,
          `    }`,
        ]
      : []),
    `}`,
    ``,
  );
}

export interface HatchWrapperEnv {
  /** The `<Name>Port` field the wrapper calls through. */
  readonly portField: string;
  /** The `<Handler>Ctx` class the call's context value is built from. */
  readonly ctxName: string;
  /** The `<Handler>Repositories` record its `repositories()` answers. */
  readonly reposName: string;
  /** The handler's return type as Java spells it, when it declares one (the
   *  call's value is answered). */
  readonly returnType?: string;
  /** The render context the gates' expressions resolve names through: a param
   *  reads off `request`. */
  readonly renderCtx: JavaRenderContext;
}

/** The Java spelling of a request field read inside a gate. */
export const hatchRequestField = (name: string): string =>
  `request.${DOMAIN_NAMES.java.prop(name)}()`;

/** The statements of `handle(request)` at method-body indent (8), ending with
 *  the answer.  `request` and the injected fields are in scope; `currentUser`
 *  is declared here exactly when the plan puts the caller on `ctx`.  The unit
 *  of work is a transaction taken from the injected manager, so the commit and
 *  the events that follow it are statements of their own. */
export function renderHatchWrapper(
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  env: HatchWrapperEnv,
): string[] {
  const out: string[] = [];
  const { ctxName, reposName, returnType } = env;
  if (hatch.ctx.principal) out.push(`        var currentUser = currentUserAccessor.user();`);
  let holdsTransaction = false;
  for (const step of hatch.steps) {
    switch (step.kind) {
      case "gates": {
        if (step.gates.length === 0) break;
        const target = javaWorkflowStmtTarget(
          ctx,
          env.renderCtx,
          undefined,
          collectUnionFindLets(step.gates),
          undefined,
          undefined,
          writeScopeContext(step.gates, ctx),
        );
        out.push(...renderWorkflowStmtChunks(step.gates, target, "        ").flat());
        break;
      }
      case "unit-of-work": {
        holdsTransaction = step.transaction.holdsTransaction;
        const repos = hatch.ctx.repositories.map((r) => repoField(r.aggName));
        out.push(
          `        var __events = new ${javaRef("java.util", "ArrayList")}<${javaEventRef("DomainEvent")}>();`,
          `        var ctx = new ${ctxName}(new ${reposName}(${repos.join(", ")}), __events::add${hatch.ctx.principal ? ", currentUser" : ""});`,
        );
        if (holdsTransaction) {
          out.push(
            `        var __transaction = transactionManager.getTransaction(org.springframework.transaction.TransactionDefinition.withDefaults());`,
          );
        }
        break;
      }
      case "call": {
        const call = `invoke(request, ctx)`;
        if (!holdsTransaction) {
          out.push(returnType ? `        var __result = ${call};` : `        ${call};`);
          break;
        }
        // A raised error (the 501 of an unimplemented body included) rolls the
        // transaction back and reaches neither the commit nor the events.
        out.push(
          ...(returnType ? [`        ${returnType} __result;`] : []),
          `        try {`,
          returnType ? `            __result = ${call};` : `            ${call};`,
          `        } catch (RuntimeException | Error __e) {`,
          `            transactionManager.rollback(__transaction);`,
          `            throw __e;`,
          `        }`,
        );
        break;
      }
      case "commit": {
        // A query handler holds no transaction, so it commits nothing.
        if (holdsTransaction) out.push(`        transactionManager.commit(__transaction);`);
        break;
      }
      case "events": {
        out.push(
          `        for (var __event : __events) {`,
          `            ${javaProjectRef("StructuredLog")}.event(${javaLogEvent("eventDispatched")}, "event_type", __event.getClass().getSimpleName());`,
          `            eventPublisher.publishEvent(__event);`,
          `        }`,
        );
        break;
      }
      default: {
        const unreachable: never = step;
        return unreachable;
      }
    }
  }
  if (returnType) out.push(`        return __result;`);
  return out;
}

/** The private `invoke`: the log event, the span and the call, named by the
 *  hatch's owner key. */
function renderInvoke(
  h: Handler,
  hatch: HandlerHatch,
  env: HatchWrapperEnv,
  ret: string,
  requestType: string,
): string[] {
  const owner = JSON.stringify(hatch.owner);
  const call = `${env.portField}.handle(request, ctx)`;
  return [
    `    private ${ret} invoke(${requestType} request, ${javaHatchCtxName(h)} ctx) {`,
    `        ${javaProjectRef("StructuredLog")}.event(${javaLogEvent("externHandlerInvoked")}, "handler", ${owner});`,
    `        var __span = ${javaProjectRef("Tracing")}.TRACER.spanBuilder(${owner}).startSpan();`,
    `        try (${javaRef("io.opentelemetry.context", "Scope")} _ = __span.makeCurrent()) {`,
    env.returnType ? `            return ${call};` : `            ${call};`,
    `        } catch (RuntimeException __e) {`,
    `            __span.setStatus(${javaRef("io.opentelemetry.api.trace", "StatusCode")}.ERROR);`,
    `            throw __e;`,
    `        } finally {`,
    `            __span.end();`,
    `        }`,
    `    }`,
  ];
}

/** The generated `<Name>Handler` @Service of a hand-written handler. */
export function renderHatchHandlerClass(
  h: Handler,
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  basePkg: string,
  appPkg: string,
  /** The render context the gates resolve names through (the handler's own,
   *  as a bodied handler's). */
  base: JavaRenderContext,
): string {
  const handlerName = `${h.name}Handler`;
  const portName = `${h.name}Port`;
  const portField = DOMAIN_NAMES.java.stem(portName);
  const ret = h.returnType ? renderJavaType(h.returnType) : "void";
  const env: HatchWrapperEnv = {
    portField,
    ctxName: javaHatchCtxName(h),
    reposName: javaHatchReposName(h),
    ...(h.returnType ? { returnType: ret } : {}),
    renderCtx: { ...base, paramExpr: hatchRequestField },
  };
  const requestType = javaHatchRequestType(h, hatch);
  const body = renderHatchWrapper(hatch, ctx, env);
  const holdsTx = hatch.steps.some(
    (s) => s.kind === "unit-of-work" && s.transaction.holdsTransaction,
  );
  const repoAggs = [...new Set(hatch.ctx.repositories.map((r) => r.aggName))];
  const manager = javaRef("org.springframework.transaction", "PlatformTransactionManager");
  const publisher = javaRef("org.springframework.context", "ApplicationEventPublisher");
  const accessor = javaProjectRef("CurrentUserAccessor");
  const ctorParams = [
    `${portName} ${portField}`,
    ...(holdsTx ? [`${manager} transactionManager`] : []),
    ...repoAggs.map((a) => `${javaProjectRef(`${a}Repository`)} ${repoField(a)}`),
    `${publisher} eventPublisher`,
    ...(hatch.ctx.principal ? [`${accessor} currentUserAccessor`] : []),
  ];
  return lines(
    `package ${appPkg};`,
    ``,
    ...externDomainImports(basePkg),
    ``,
    `import org.springframework.stereotype.Service;`,
    ``,
    `@Service`,
    `public class ${handlerName} {`,
    `    private final ${portName} ${portField};`,
    holdsTx ? `    private final ${manager} transactionManager;` : null,
    ...repoAggs.map(
      (a) => `    private final ${javaProjectRef(`${a}Repository`)} ${repoField(a)};`,
    ),
    `    private final ${publisher} eventPublisher;`,
    hatch.ctx.principal ? `    private final ${accessor} currentUserAccessor;` : null,
    ``,
    `    public ${handlerName}(${ctorParams.join(", ")}) {`,
    `        this.${portField} = ${portField};`,
    holdsTx ? `        this.transactionManager = transactionManager;` : null,
    ...repoAggs.map((a) => `        this.${repoField(a)} = ${repoField(a)};`),
    `        this.eventPublisher = eventPublisher;`,
    hatch.ctx.principal ? `        this.currentUserAccessor = currentUserAccessor;` : null,
    `    }`,
    ``,
    `    public ${ret} handle(${requestType} request) {`,
    ...body,
    `    }`,
    ``,
    ...renderInvoke(h, hatch, env, ret, requestType),
    `}`,
    ``,
  );
}
