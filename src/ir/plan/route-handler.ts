// Which handler a `route` reaches.
//
// A `send <Ctx>.<Record>` route reaches the record's one handler, the answer
// `handlerFor` gives.  The
// route stores no handler name, so every reader (the validator, each
// backend's explicit-route emitter, the OpenAPI document, the entry surface)
// asks here, and two readers can never reach different handlers for one
// route.  `test/system/route-handler-census.test.ts` keeps it the only reader
// of a route's binding.

import type {
  CommandHandlerIR,
  QueryHandlerIR,
  RouteIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { commandStarts, workflowRunPath } from "../util/workflow-command-route.js";
import { type CommandBusContext, handlerFor, workflowCommandPath } from "./command-bus.js";
import { sendsIn } from "./workflow-sends.js";
import { startHandler, type WorkflowStart, workflowStartFor } from "./workflow-start.js";

/** The handler a route dispatches to, and whether it is a write or a read.
 *  A route whose record a workflow `create` catches reaches that workflow's
 *  start, seen as a `commandHandler` (`startHandler`); `start` says so. */
export type RoutedHandler =
  | {
      readonly kind: "command";
      readonly handler: CommandHandlerIR;
      readonly start?: WorkflowStart;
    }
  | { readonly kind: "query"; readonly handler: QueryHandlerIR };

/** The context a route dispatches into. */
export function routeContext(route: RouteIR): string {
  return route.binding.context;
}

/** The name of the handler a route reaches in `ctx`: the one
 *  `commandHandler` / `queryHandler` catching the sent record, or the workflow
 *  it starts (`routedStart`).  Undefined
 *  when a sent record has no catcher there (none, several, or the create of
 *  a workflow whose own command route the route stands for). */
export function routeHandlerName(route: RouteIR, ctx: CommandBusContext): string | undefined {
  const b = route.binding;
  if (b.kind === "handler") return b.handler;
  const start = routedStart(route, ctx);
  if (start) return start.workflow.name;
  const caught = handlerFor(ctx, b.record);
  return caught && caught.handler.form !== "workflow-create" ? caught.handler.name : undefined;
}

/** The handler a route reaches in `ctx`: a declared handler, or the start of
 *  the workflow whose `create` catches the sent record (`routedStart`).
 *  Undefined when it reaches none there. */
export function routeHandler(route: RouteIR, ctx: CommandBusContext): RoutedHandler | undefined {
  const start = routedStart(route, ctx);
  if (start) return { kind: "command", handler: startHandler(start), start };
  const name = routeHandlerName(route, ctx);
  return name === undefined ? undefined : declaredHandler(name, ctx);
}

/** The `commandHandler` / `queryHandler` named `name` in `ctx`. */
export function declaredHandler(name: string, ctx: CommandBusContext): RoutedHandler | undefined {
  const cmd = (ctx.commandHandlers ?? []).find((h) => h.name === name);
  if (cmd) return { handler: cmd, kind: "command" };
  const qry = (ctx.queryHandlers ?? []).find((h) => h.name === name);
  return qry ? { handler: qry, kind: "query" } : undefined;
}

/** The declared handler a workflow `send` of `record` reaches in `ctx`: the
 *  one `commandHandler` / `queryHandler` catching the record.  Undefined when
 *  none does, several do, or a workflow `create` does. */
export function sentHandler(ctx: CommandBusContext, record: string): RoutedHandler | undefined {
  const caught = handlerFor(ctx, record);
  return caught && caught.handler.form !== "workflow-create"
    ? declaredHandler(caught.handler.name, ctx)
    : undefined;
}

/** The body a `send` of `record` runs in `ctx` (`sentHandler`), with whether it
 *  answers a read or a write. */
export function sentBody(
  ctx: CommandBusContext,
  record: string,
): { name: string; entry: "command" | "query"; statements: readonly WorkflowStmtIR[] } | undefined {
  const sent = sentHandler(ctx, record);
  return sent && { name: sent.handler.name, entry: sent.kind, statements: sent.handler.statements };
}

/** The context a route dispatches into, among `contexts`, with the handler it
 *  reaches there. */
export function resolveRoute<C extends CommandBusContext>(
  route: RouteIR,
  contexts: ReadonlyMap<string, C> | readonly C[],
): { readonly context: C; readonly routed: RoutedHandler } | undefined {
  const name = routeContext(route);
  const context =
    contexts instanceof Map
      ? contexts.get(name)
      : (contexts as readonly C[]).find((c) => c.name === name);
  if (!context) return undefined;
  const routed = routeHandler(route, context);
  return routed ? { context, routed } : undefined;
}

/** The workflow start a `send` route reaches: its record's one catcher is a
 *  workflow `create`, and the route is not that workflow's own command route
 *  (`startedWorkflow`), which answers its slot itself. */
export function routedStart(route: RouteIR, ctx: CommandBusContext): WorkflowStart | undefined {
  const b = route.binding;
  if (b.kind !== "send" || b.context !== ctx.name || startedWorkflow(route, ctx)) return undefined;
  return workflowStartFor(ctx, b.record);
}

/** The workflow whose command route `route` stands for: a `POST
 *  /workflows/<w>` route sending the record its primary create catches — the
 *  implicit `Start<W>` of a positional create, or the declared `command`
 *  record of `create(c: Record)`.  The workflow's command route answers the
 *  slot, so the route claims no slot of its own; a route sending the start
 *  record anywhere else reaches the start (`routedStart`).  Answers the workflow as that
 *  start runs it (`CommandStart.wf`): a named one has its own parameters and result. */
export function startedWorkflow(route: RouteIR, ctx: CommandBusContext): WorkflowIR | undefined {
  const b = route.binding;
  if (b.kind !== "send" || b.context !== ctx.name || route.method.toUpperCase() !== "POST")
    return undefined;
  // A context whose derived routes no api serves has no command route to stand
  // for: the written route is the only one there is.
  if (ctx.derivedSurface === "unmounted") return undefined;
  const caught = handlerFor(ctx, b.record)?.handler;
  if (caught?.form !== "workflow-create") return undefined;
  const wf = (ctx.workflows as readonly WorkflowIR[]).find((w) => w.name === caught.workflow);
  if (!wf) return undefined;
  const created = caught.name === "create" ? null : caught.name;
  // The workflow's own command route, or the one a further named create has
  // beside it (`/workflows/<w>/<name>`).
  if (route.path !== workflowCommandPath(wf.name, created)) return undefined;
  return commandStarts(wf).find((start) => workflowRunPath(start.wf) === route.path)?.wf;
}

/** The workflow starts a workflow `send` or one of `routes` reaches in
 *  `contexts`, once each, in the order they are first reached: sends in
 *  context and workflow order, then routes.  A backend that renders starts
 *  renders exactly these. */
export function reachedWorkflowStarts(
  contexts: readonly CommandBusContext[],
  routes: readonly RouteIR[],
): WorkflowStart[] {
  const out: WorkflowStart[] = [];
  const add = (start: WorkflowStart | undefined): void => {
    if (start && !out.some((s) => s.context === start.context && s.record === start.record))
      out.push(start);
  };
  for (const ctx of contexts)
    for (const wf of ctx.workflows) {
      const bodies = [
        ...wf.creates.map((c) => c.statements),
        ...wf.subscriptions.map((o) => o.statements),
      ];
      for (const send of bodies.flatMap((b) => sendsIn(b))) {
        const target = contexts.find((c) => c.name === send.context);
        if (target) add(workflowStartFor(target, send.record));
      }
    }
  for (const route of routes) {
    const ctx = contexts.find((c) => c.name === routeContext(route));
    if (ctx) add(routedStart(route, ctx));
  }
  return out;
}
