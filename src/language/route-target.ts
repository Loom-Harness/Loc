// The handler a `route` reaches, read off the AST.
//
// `route M "p" send Ctx.Record` names the request record, and the handler is the record's one catcher: the
// `commandHandler` / `queryHandler` whose only parameter is typed by that
// record.  The IR settles the same question through the plan fact
// `handlerFor` (`src/ir/plan/command-bus.ts`), which also counts a workflow
// `create`; this AST twin serves the language-side readers (typing, the
// printer) that run before lowering, and answers `undefined` whenever the
// record has no one handler, which phase ⑦ refuses.

import type { Reference } from "langium";
import { snake } from "../util/naming.js";
import { startRecordName } from "../util/start-record.js";
import type {
  BoundedContext,
  CommandHandler,
  QueryHandler,
  Route,
  Workflow,
  WorkflowCreateDecl,
} from "./generated/ast.js";
import {
  isCommandHandler,
  isNamedType,
  isPayloadDecl,
  isQueryHandler,
  isWorkflow,
  isWorkflowCreateDecl,
} from "./generated/ast.js";

/** The sent record's context. */
export function routeContextRef(route: Route): Reference<BoundedContext> | undefined {
  return route.sends?.context;
}

/** The handler a route reaches, by name: the one handler in the record's
 *  context taking the sent record as its only parameter. */
export function routeHandlerName(
  route: Route,
  ctx: BoundedContext | undefined,
): string | undefined {
  const record = route.sends?.record;
  return record && ctx ? recordHandler(record, ctx)?.name : undefined;
}

/** The one handler of `ctx` taking the request record `record` as its only
 *  parameter. */
export function recordHandler(
  record: string,
  ctx: BoundedContext,
): CommandHandler | QueryHandler | undefined {
  const catchers = ctx.members.filter(
    (m): m is CommandHandler | QueryHandler =>
      (isCommandHandler(m) || isQueryHandler(m)) &&
      m.params.length === 1 &&
      isNamedType(m.params[0]?.type?.base) &&
      m.params[0]!.type.base.target.$refText === record,
  );
  return catchers.length === 1 ? catchers[0] : undefined;
}

/** The workflow `create`s of `ctx` that catch `record`: each takes it as its
 *  only parameter, or is the positional create of its implicit record (`Start<W>`,
 *  `<Name><W>` for a named one). */
function recordStarts(
  record: string,
  ctx: BoundedContext,
): { workflow: Workflow; create: WorkflowCreateDecl }[] {
  const declared = ctx.members.some((m) => isPayloadDecl(m) && m.name === record);
  const found: { workflow: Workflow; create: WorkflowCreateDecl }[] = [];
  for (const wf of ctx.members.filter(isWorkflow)) {
    for (const c of wf.members.filter(isWorkflowCreateDecl)) {
      if (c.correlation) continue;
      const takesRecord =
        c.params.length === 1 &&
        isNamedType(c.params[0]?.type?.base) &&
        c.params[0]!.type.base.target.$refText === record;
      const implicit =
        !declared && !takesRecord && record === startRecordName(wf.name, c.name ?? null);
      if (takesRecord || implicit) found.push({ workflow: wf, create: c });
    }
  }
  return found;
}

/** The workflow `create` a `send` route starts: the sent record's one catcher
 *  is a workflow's command create (it takes the record as its only parameter,
 *  or it is the positional create of its implicit record).  `own`:
 *  the route is that workflow's own command route.  The AST twin of the plan's
 *  `routedStart` / `startedWorkflow` (`src/ir/plan/route-handler.ts`). */
export function routeStartCreate(
  route: Route,
  ctx: BoundedContext | undefined,
): { workflow: Workflow; create: WorkflowCreateDecl; own: boolean } | undefined {
  const record = route.sends?.record;
  if (!record || !ctx || routeHandlerName(route, ctx) !== undefined) return undefined;
  const found = recordStarts(record, ctx);
  const only = found.length === 1 ? found[0] : undefined;
  if (!only) return undefined;
  // The workflow's own command route answers its unnamed create's record, and the one
  // beside it (`/workflows/<w>/<name>`) a named create's.
  const beside = only.create.name ? `/${snake(only.create.name)}` : "";
  const own =
    route.method.toUpperCase() === "POST" &&
    route.path === `/workflows/${snake(only.workflow.name)}${beside}`;
  return { ...only, own };
}
