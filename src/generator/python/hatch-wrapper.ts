// The generated wrapper around a hand-written (`extern`) command / query
// handler, rendered from the plan fact `handlerHatch` (D-HATCH-CONTRACT).
//
// The plan decides the steps, the request the body receives and the context
// surface it reaches; this file only spells them in Python / FastAPI: the
// `requires` gates through the workflow statement target the bodied handlers
// use, the unit of work as the request's session (committed by the route once
// it answers below 400, exactly as a bodied command handler's), and the call
// as `(request, ctx)` inside a log event and a span named by the hatch's
// owner key.

import type { HandlerHatch } from "../../ir/plan/handler-hatch.js";
import type {
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  QueryHandlerIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { requestRecordFor } from "../../ir/util/handler-contracts.js";
import { lines } from "../../util/code-builder.js";
import { PY_IMPORTS, pyRef } from "../_imports/python.js";
import { LogEvents } from "../_obs/log-events.js";
import { DOMAIN_NAMES, pythonModuleFnName } from "../_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../_workflow/stmt-target.js";
import { PY } from "./py-symbols.js";
import { type PyRenderContext, renderPyType } from "./render-expr.js";
import { PY_HTTP as H, repoClassRef } from "./routes-builder.js";
import { pySaveRenderer } from "./stamp-call.js";
import { pyWorkflowStmtTarget } from "./workflows-builder.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

const DOMAIN_EVENT = pyRef("app.domain.events", "DomainEvent");
const TRACER = pyRef("app.obs.tracing", "tracer");

/** The generated module holding the request class, the repositories and the
 *  `<Handler>Ctx` the hand-written body is typed with.  It sits apart from the
 *  dispatch module so the user-owned impl can import it without a cycle. */
export const hatchCtxModule = (h: Handler): string =>
  `app.application.${pythonModuleFnName(h.name)}_ctx`;
export const hatchCtxPath = (h: Handler): string =>
  `app/application/${pythonModuleFnName(h.name)}_ctx.py`;
export const hatchCtxName = (h: Handler): string => `${h.name}Ctx`;
const hatchReposName = (h: Handler): string => `${h.name}Repositories`;

/** The request class the hand-written body receives: the declared record, or
 *  a class of the handler's parameters keyed by name. */
export function hatchRequestName(h: Handler, hatch: HandlerHatch): string {
  return hatch.request.kind === "record" && hatch.request.param.type.kind === "entity"
    ? hatch.request.param.type.name
    : `${h.name}Request`;
}

/** The fields of the request class: the record's, or the parameters'. */
function requestFields(
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
): readonly { name: string; type: TypeIR }[] {
  if (hatch.request.kind === "record") {
    return requestRecordFor(hatch.request.param.type, ctx)?.fields ?? [];
  }
  return hatch.request.params;
}

export interface HatchWrapperEnv {
  /** The user's impl function marker (`place_order_impl`). */
  readonly implFn: string;
  /** Whether the handler declares a return type (the call's value is answered). */
  readonly hasReturn: boolean;
  /** The dispatcher expression the context's repositories are built with. */
  readonly dispatcherExpr: string;
  /** The render context the gate expressions resolve names through. */
  readonly rctx: PyRenderContext;
}

/** The wrapper's statements at function-body indent (4), ending with the
 *  return.  `session`, the flat request fields and (with a principal)
 *  `current_user` are in scope. */
export function renderHatchWrapper(
  h: Handler,
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  env: HatchWrapperEnv,
): string[] {
  const out: string[] = [];
  let holdsTransaction = false;
  for (const step of hatch.steps) {
    switch (step.kind) {
      case "gates": {
        if (step.gates.length === 0) break;
        const target = pyWorkflowStmtTarget(
          env.rctx,
          ctx,
          new Set(),
          pySaveRenderer([], ctx.aggregates),
        );
        out.push(...renderWorkflowStmtChunks(step.gates, target, "    ").flat());
        break;
      }
      case "unit-of-work": {
        holdsTransaction = step.transaction.holdsTransaction;
        out.push(`    workflow_events: list[${DOMAIN_EVENT}] = []`);
        out.push(`    dispatcher = ${env.dispatcherExpr}`);
        break;
      }
      case "call": {
        out.push(...callLines(h, hatch, ctx, env));
        break;
      }
      case "commit": {
        // A command handler's unit of work is the request's session: it
        // commits here, so the events below follow a committed unit of work
        // and a raised error reaches neither.  The route's later commit of the
        // same session is a no-op.  A query handler holds none.
        if (holdsTransaction) out.push("    await session.commit()");
        break;
      }
      case "events": {
        // A context that declares no event has nothing `ctx.emit` could raise
        // (its `DomainEvent` is `Never`), so there is nothing to dispatch.
        if (hatch.ctx.events.length === 0) break;
        out.push("    for ev in workflow_events:");
        out.push("        await dispatcher.dispatch(ev)");
        break;
      }
      default: {
        const unreachable: never = step;
        return unreachable;
      }
    }
  }
  if (env.hasReturn) out.push("    return result");
  return out;
}

/** The log event, the span and the call. */
function callLines(
  h: Handler,
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  env: HatchWrapperEnv,
): string[] {
  const owner = JSON.stringify(hatch.owner);
  const binding = (n: string): string => DOMAIN_NAMES.python.binding(n);
  const request = `${pyRef(hatchCtxModule(h), hatchRequestName(h, hatch))}(${requestFields(
    hatch,
    ctx,
  )
    .map((f) => `${binding(f.name)}=${binding(f.name)}`)
    .join(", ")})`;
  const repos = hatch.ctx.repositories.map(
    (r) => `${binding(r.repoName)}=${repoClassRef(r.aggName)}(session, dispatcher)`,
  );
  const event = LogEvents.externHandlerInvoked;
  return [
    `    ${PY.log}(${JSON.stringify(event.level)}, ${JSON.stringify(event.event)}, handler=${owner})`,
    `    with ${TRACER}.start_as_current_span(${owner}):`,
    `        ${env.hasReturn ? "result = " : ""}await ${env.implFn}(`,
    `            ${request},`,
    `            ${pyRef(hatchCtxModule(h), hatchCtxName(h))}(`,
    `                repositories=${pyRef(hatchCtxModule(h), hatchReposName(h))}(${repos.join(", ")}),`,
    `                emit=workflow_events.append,`,
    ...(hatch.ctx.principal ? [`                current_user=current_user,`] : []),
    `            ),`,
    `        )`,
  ];
}

/** The generated module declaring the request class and the context the
 *  hand-written body is typed with. */
export function renderHatchCtxModule(
  h: Handler,
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
): string {
  const binding = (n: string): string => DOMAIN_NAMES.python.binding(n);
  const dataclass = `@${pyRef("dataclasses", "dataclass")}(frozen=True)`;
  const fields = requestFields(hatch, ctx);
  const repos = hatch.ctx.repositories;
  return lines(
    `"""${h.name} hand-written handler context.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    "",
    "",
    dataclass,
    `class ${hatchRequestName(h, hatch)}:`,
    ...(fields.length > 0
      ? fields.map((f) => `    ${binding(f.name)}: ${renderPyType(f.type)}`)
      : ["    pass"]),
    "",
    "",
    dataclass,
    `class ${hatchReposName(h)}:`,
    ...(repos.length > 0
      ? repos.map((r) => `    ${binding(r.repoName)}: ${repoClassRef(r.aggName)}`)
      : ["    pass"]),
    "",
    "",
    dataclass,
    `class ${hatchCtxName(h)}:`,
    `    """What the hand-written body reaches: this context's repositories (on the`,
    `    handler's unit of work), \`emit\` for its events${hatch.ctx.principal ? ", and the caller" : ""}."""`,
    "",
    `    repositories: ${hatchReposName(h)}`,
    `    emit: ${pyRef("collections.abc", "Callable")}[[${DOMAIN_EVENT}], None]`,
    ...(hatch.ctx.principal ? [`    current_user: ${H.User}`] : []),
    "",
  );
}
