// The scaffold macros on a frozen backend.
//
// Macros never read target facts: `scaffoldApi(of: S)` prints the routes of
// subdomain `S`, and `scaffoldHandlers` prints the handlers those routes reach,
// on every host.  A frozen backend takes no new rendering, so it emits neither:
// it serves `S` through its derived surface, exactly as it served the api
// before the macros printed it.  These two views are that rule, read by
// `src/system/deployable-view.ts` for a frozen deployable only.
//
// The derived surface has no event-stream read, so a frozen backend serves no
// `GET /<coll>/{id}/events` the scaffold printed — a listed known difference
// (docs/target-language.md).  An `events(id)` the author writes is refused.

import type { ApiIR, BoundedContextIR, ParamIR, WorkflowStmtIR } from "../types/loom-ir.js";
import type { OriginRef } from "../types/origin.js";
import { macroNameOf } from "../types/origin.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { routeContext, routeHandlerName } from "./route-handler.js";
import { sendsIn } from "./workflow-steps.js";

const SCAFFOLD_API = "scaffoldApi";
const SCAFFOLD_HANDLERS = "scaffoldHandlers";

/** `api` with the routes `scaffoldApi` wrote replaced by the derived surface of
 *  the subdomain they cover. */
export function withScaffoldedApiDerived(api: ApiIR): ApiIR {
  const routes = api.routes.filter((r) => macroNameOf(r.origin) !== SCAFFOLD_API);
  if (routes.length === api.routes.length) return api;
  // A success status the macro declared belongs to a record only its routes send.
  const sent = new Set(
    routes.flatMap((r) => (r.binding.kind === "send" ? [r.binding.record] : [])),
  );
  const routeStatuses = Object.fromEntries(
    Object.entries(api.routeStatuses).filter(([record]) => sent.has(record)),
  );
  return { ...api, routes, routeStatuses };
}

/** `ctx` without the handlers `scaffoldHandlers` wrote, but for one an
 *  authored construct reaches — a body of `ctx` that `send`s its record, or a
 *  route of `apis` the author wrote to it: those are served on every host. */
export function withoutScaffoldedHandlers<C extends BoundedContextIR>(
  ctx: C,
  apis: readonly ApiIR[] = [],
): C {
  const sent = new Set<string>();
  const routed = new Set<string>();
  for (const api of apis) {
    for (const r of api.routes) {
      if (macroNameOf(r.origin) === SCAFFOLD_API || routeContext(r) !== ctx.name) continue;
      const name = routeHandlerName(r, ctx);
      if (name !== undefined) routed.add(name);
    }
  }
  const bodies = [
    ...ctx.workflows.flatMap((w) => [
      ...w.creates.map((c) => c.statements),
      ...w.subscriptions.map((o) => o.statements),
    ]),
    ...[...ctx.commandHandlers, ...(ctx.queryHandlers ?? [])]
      .filter((h) => macroNameOf(h.origin) !== SCAFFOLD_HANDLERS)
      .map((h) => h.statements),
  ];
  for (const send of bodies.flatMap((b) => sendsIn(b))) {
    if (send.context === ctx.name) sent.add(send.record);
  }
  const dropped = (h: {
    name: string;
    origin?: OriginRef;
    params: readonly ParamIR[];
  }): boolean => {
    if (macroNameOf(h.origin) !== SCAFFOLD_HANDLERS || routed.has(h.name)) return false;
    const t = h.params.length === 1 ? h.params[0]?.type : undefined;
    return !(t?.kind === "entity" && sent.has(t.name));
  };
  const commands = ctx.commandHandlers.filter((h) => !dropped(h));
  const queries = (ctx.queryHandlers ?? []).filter((h) => !dropped(h));
  if (
    commands.length === ctx.commandHandlers.length &&
    queries.length === (ctx.queryHandlers ?? []).length
  )
    return ctx;
  return { ...ctx, commandHandlers: commands, queryHandlers: queries };
}

/** True when a handler body reads an event stream (`<Repo>.events(id)`). */
export function readsEventStream(h: { statements: readonly WorkflowStmtIR[] }): boolean {
  let reads = false;
  for (const top of h.statements)
    walkWorkflowStmtsDeep(top, (st) => {
      if (st.kind === "event-stream-let") reads = true;
    });
  return reads;
}
