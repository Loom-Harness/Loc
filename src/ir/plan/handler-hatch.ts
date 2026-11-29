// The contract of a hand-written (`extern`) command or query handler, and the
// generated wrapper around it (D-HATCH-CONTRACT).
//
// The generated handler keeps its backend's idiomatic shape; only the
// hand-written body has the one shape every backend shares: it takes the
// handler's request and one context object, `(record, ctx)`.  The request is
// the handler's one declared `command` / `query` record; a handler that
// declares other parameters receives them as one object keyed by name.  `ctx` reaches
// exactly what this plan lists — the context's own repositories (so tenant
// scope, row rules, invariants and audit apply to every write as they do in a
// generated body), the context's own events (`ctx.emit`), and the caller —
// and nothing else: no raw database access, no other context's repositories,
// no command sends, no HTTP response, no DI container and no workflow state.
//
// The wrapper runs, in order, the steps `handlerHatch(…).steps` lists:
//
//   1. `gates`        — the handler's `requires` gates, checked against the
//                       caller before anything else.  The list is empty until
//                       a handler can declare a gate (a gates-only `extern`
//                       body); every backend renders the step from the list
//                       all the same, with the renderer its bodied handlers'
//                       `requires` statements use, so filling the list later
//                       changes no wrapper.
//   2. `unit-of-work` — the transaction `bodyIsolation` gives the handler: a
//                       command handler holds one, a query handler none.  The
//                       hand-written body reads and writes inside it.
//   3. `call`         — the hand-written body, `(record, ctx)`.  An
//                       unimplemented body answers 501.  A declared error
//                       answer keeps nothing: the unit of work rolls back.
//   4. `commit`       — the unit of work commits.
//   5. `events`       — the events `ctx.emit` raised are dispatched once it has
//                       committed.
//
// A log event and a span go around the call, named by the hatch's owner key
// (`Ctx.Handler`, the key `src/ir/util/hatch-contract.ts` tags the stub with);
// the event names live in the generator's log-event catalog.
//
// Backends read this; none decides a hand-written handler's steps, its
// context surface or its unimplemented answer itself.

import type {
  BoundedContextIR,
  CommandHandlerIR,
  ParamIR,
  QueryHandlerIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { dispatchedRecord, type HandlerBinding } from "./command-bus.js";
import { type BodyIsolation, bodyIsolation, handlerScope } from "./workflow-transaction.js";

/** A gate the wrapper checks before the call: the same `requires` statement a
 *  bodied handler's body leads with. */
export type HatchGateIR = Extract<WorkflowStmtIR, { kind: "requires" }>;

/** One step of the wrapper, in the order it runs. */
export type HatchStep =
  | { readonly kind: "gates"; readonly gates: readonly HatchGateIR[] }
  | { readonly kind: "unit-of-work"; readonly isolation: BodyIsolation }
  | { readonly kind: "call" }
  | { readonly kind: "commit" }
  | { readonly kind: "events" };

/** What the hand-written body's `ctx` reaches. */
export interface HatchContextSurface {
  /** The owning context's repositories, by repository name. */
  readonly repositories: readonly { readonly repoName: string; readonly aggName: string }[];
  /** The events `ctx.emit` may raise: the owning context's own. */
  readonly events: readonly string[];
  /** True: the caller is on `ctx`. */
  readonly principal: true;
}

/** What the hand-written body receives as its first argument: the handler's
 *  one declared request record, or — for a handler declaring other
 *  parameters — those parameters as one object keyed by name. */
export type HatchRequest =
  | { readonly kind: "record"; readonly param: ParamIR }
  | { readonly kind: "params"; readonly params: readonly ParamIR[] };

/** The hand-written handler's contract and its wrapper. */
export interface HandlerHatch {
  /** `Ctx.Handler` — the hatch's owner key, also its log and span name. */
  readonly owner: string;
  readonly role: "command" | "query";
  /** The body's first argument. */
  readonly request: HatchRequest;
  /** The bus entry the handler is dispatched through, when the handler is the
   *  one catcher of a declared record. */
  readonly record?: HandlerBinding;
  readonly steps: readonly HatchStep[];
  readonly ctx: HatchContextSurface;
  /** The answer of a body that is not implemented yet. */
  readonly unimplemented: { readonly status: 501 };
}

/** The contract of `h` in `ctx`, or `undefined` when `h` is not hand-written.
 *  `gates` is empty until a handler can declare one. */
export function handlerHatch(
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): HandlerHatch | undefined {
  if (!h.extern) return undefined;
  const role = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command";
  const record = dispatchedRecord(ctx, h.name);
  const gates: HatchGateIR[] = [];
  const only = h.params.length === 1 ? h.params[0] : undefined;
  const request: HatchRequest =
    only?.type.kind === "entity" &&
    (only.type.declKind === "command" || only.type.declKind === "query")
      ? { kind: "record", param: only }
      : { kind: "params", params: h.params };
  return {
    owner: `${ctx.name}.${h.name}`,
    role,
    request,
    ...(record ? { record } : {}),
    steps: [
      { kind: "gates", gates },
      { kind: "unit-of-work", isolation: bodyIsolation(handlerScope(h, role), ctx) },
      { kind: "call" },
      { kind: "commit" },
      { kind: "events" },
    ],
    ctx: {
      repositories: ctx.repositories.map((r) => ({ repoName: r.name, aggName: r.aggregateName })),
      events: ctx.events.map((e) => e.name),
      principal: true,
    },
    unimplemented: { status: 501 },
  };
}
