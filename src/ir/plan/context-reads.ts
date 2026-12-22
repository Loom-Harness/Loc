// The read edges between contexts, and the cycle refusal over them.
//
// A context reads another one's data by SENDING it a query (`send Catalog.X
// { … }`, from a workflow, a command handler, a query handler or a reaction)
// or by naming its aggregate in a sibling projection (`gatheredRead`).  Which
// edges exist is a decision, not a style: a target that answered it for itself
// could reach a context's tables behind its queries.  It is made here.
//
// A query send must terminate.  A cycle of query sends — between contexts
// (A → B → A), or between the handlers of one context — is refused
// (`loom.query-send-cycle`).

import type { BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { handlerFor, sentRecord } from "./command-bus.js";
import { type GatherScope, gatheredRead } from "./gathered-read.js";
import { type SendIR, sendsIn } from "./workflow-sends.js";

/** One body that may send: its context, its own name and its statements.
 *  `handler` is set for a command or query handler, whose record other bodies
 *  send, so it is a node of the send graph. */
export interface SendingBody {
  readonly context: string;
  readonly owner: string;
  readonly handler?: string;
  readonly statements: readonly WorkflowStmtIR[];
}

export function sendingBodies(ctx: BoundedContextIR): SendingBody[] {
  return [
    ...[...ctx.commandHandlers, ...(ctx.queryHandlers ?? [])].map((h) => ({
      context: ctx.name,
      owner: `handler '${h.name}'`,
      handler: h.name,
      statements: h.statements,
    })),
    ...ctx.workflows.flatMap((wf) =>
      [...wf.creates.map((c) => c.statements), ...wf.subscriptions.map((s) => s.statements)].map(
        (statements) => ({ context: ctx.name, owner: `workflow '${wf.name}'`, statements }),
      ),
    ),
  ];
}

/** A `send` whose record is a `query` of the context it names. */
export function isQuerySend(send: SendIR, contexts: readonly BoundedContextIR[]): boolean {
  const target = contexts.find((c) => c.name === send.context);
  return target !== undefined && sentRecord(target, send.record)?.kind === "query";
}

/** The query sends of one body. */
export function querySendsIn(
  statements: readonly WorkflowStmtIR[],
  contexts: readonly BoundedContextIR[],
): SendIR[] {
  return sendsIn(statements).filter((s) => isQuerySend(s, contexts));
}

export interface ContextRead {
  readonly from: string;
  readonly to: string;
  readonly via: "query-send" | "projection";
  /** The body or projection that reads. */
  readonly owner: string;
  readonly origin?: SendIR["origin"];
}

/** Every read edge from `ctx` to another context. */
export function contextReads<C extends BoundedContextIR>(
  ctx: C,
  contexts: readonly C[],
  scope?: GatherScope<C>,
): ContextRead[] {
  const out: ContextRead[] = [];
  for (const body of sendingBodies(ctx))
    for (const send of querySendsIn(body.statements, contexts))
      if (send.context !== ctx.name)
        out.push({
          from: ctx.name,
          to: send.context,
          via: "query-send",
          owner: body.owner,
          origin: send.origin,
        });
  if (scope)
    for (const p of ctx.projections ?? [])
      for (const s of gatheredRead(p, ctx, scope))
        if (s.context !== ctx.name)
          out.push({
            from: ctx.name,
            to: s.context,
            via: "projection",
            owner: `projection '${p.name}'`,
          });
  return out;
}

/** One cycle of query sends: its nodes in order (the first again closes it). */
export interface QueryCycle {
  readonly kind: "context" | "handler";
  readonly path: readonly string[];
  readonly from: string;
  readonly origin?: SendIR["origin"];
}

interface Edge {
  readonly from: string;
  readonly to: string;
  readonly context: string;
  readonly origin?: SendIR["origin"];
}

/** The cycles of a graph, one per cycle found by a depth-first walk in
 *  declaration order. */
function cyclesOf(edges: readonly Edge[]): { path: string[]; edge: Edge }[] {
  const out: { path: string[]; edge: Edge }[] = [];
  const done = new Set<string>();
  const stack: string[] = [];
  const visit = (node: string): void => {
    stack.push(node);
    for (const e of edges.filter((x) => x.from === node)) {
      const at = stack.indexOf(e.to);
      if (at >= 0) out.push({ path: [...stack.slice(at), e.to], edge: e });
      else if (!done.has(e.to)) visit(e.to);
    }
    stack.pop();
    done.add(node);
  };
  for (const e of edges) if (!done.has(e.from)) visit(e.from);
  return out;
}

/** The query-send cycles of a system's contexts: between contexts, else among
 *  one context's handlers. */
export function querySendCycles(contexts: readonly BoundedContextIR[]): QueryCycle[] {
  const across: Edge[] = contexts.flatMap((ctx) =>
    contextReads(ctx, contexts)
      .filter((r) => r.via === "query-send")
      .map((r) => ({ from: r.from, to: r.to, context: r.from, origin: r.origin })),
  );
  const within: Edge[] = contexts.flatMap((ctx) =>
    sendingBodies(ctx).flatMap((body) =>
      querySendsIn(body.statements, contexts).flatMap((send) => {
        if (send.context !== ctx.name || body.handler === undefined) return [];
        const catcher = handlerFor(ctx, send.record)?.handler;
        if (!catcher || catcher.form === "workflow-create") return [];
        return [
          {
            from: `${ctx.name}.${body.handler}`,
            to: `${ctx.name}.${catcher.name}`,
            context: ctx.name,
            origin: send.origin,
          },
        ];
      }),
    ),
  );
  return [
    ...cyclesOf(across).map((c) => ({
      kind: "context" as const,
      path: c.path,
      from: c.edge.context,
      origin: c.edge.origin,
    })),
    ...cyclesOf(within).map((c) => ({
      kind: "handler" as const,
      path: c.path,
      from: c.edge.context,
      origin: c.edge.origin,
    })),
  ];
}
