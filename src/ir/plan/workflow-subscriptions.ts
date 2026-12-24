// The body an event subscription runs, and what a workflow does with an event
// it both starts on and reacts to.
//
// A workflow subscribes to an event either with an event-triggered `create`
// (the starter) or with an `on` reactor.  A workflow that declares BOTH for the
// same event is start-or-continue, state-based and event-sourced alike: the
// `create` runs when the event's key has no instance, the `on` when it has
// one, never both.  The pair is ONE listener — the starter's — because only a
// single transaction can answer "is there an instance?" for both bodies: as
// two listeners, delivered and retried apart, a second event could reach the
// reactor before the first one's start committed and be dropped by both.

import type { EventSubscriptionIR, ExprIR, WorkflowIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { isStatelessWorkflow } from "./workflow-stateless.js";

/** What one subscription runs: the matching `on` reactor's or event-triggered
 *  `create`'s statements, exit saves and correlation. */
export interface SubscriptionHandler {
  statements: WorkflowStmtIR[];
  saves: { name: string; aggName: string; repoName: string }[];
  correlation: ExprIR | undefined;
}

/** The handler `sub` runs on `wf`, or `undefined` when the workflow declares
 *  no matching reactor / starter. */
export function subscriptionHandler(
  wf: WorkflowIR,
  sub: Pick<EventSubscriptionIR, "trigger" | "event" | "param">,
  /** Which of several handlers with the same trigger, event and binding name
   *  `sub` is (`bindingOrdinal`). */
  ordinal = 0,
): SubscriptionHandler | undefined {
  if (sub.trigger === "on") {
    const on = (wf.subscriptions ?? []).filter(
      (o) => o.event === sub.event && o.param === sub.param,
    )[ordinal];
    return on
      ? { statements: on.statements, saves: on.savesAtExit, correlation: on.correlation }
      : undefined;
  }
  const cr = (wf.creates ?? []).filter(
    (c) => c.eventRef === sub.event && c.eventBinding === sub.param,
  )[ordinal];
  return cr
    ? { statements: cr.statements, saves: cr.savesAtExit, correlation: cr.correlation }
    : undefined;
}

/** `sub`'s position among the subscriptions of `subs` that share its workflow,
 *  trigger and event — and, with `sameBinding`, its binding name.  A workflow
 *  may declare several `on` handlers for one event, each its own listener: the
 *  position names its handler function and picks its body. */
export function subscriptionOrdinal(
  sub: EventSubscriptionIR,
  subs: readonly EventSubscriptionIR[],
  sameBinding = false,
): number {
  const same = subs.filter(
    (s) =>
      !s.projection &&
      s.workflow === sub.workflow &&
      s.trigger === sub.trigger &&
      s.event === sub.event &&
      (!sameBinding || s.param === sub.param),
  );
  return Math.max(0, same.indexOf(sub));
}

/** True when the event-sourced `wf` both starts on `event` (an event-triggered
 *  `create`) and reacts to it (an `on`), so its one handler folds the stream
 *  once: the starter no-ops when the stream already exists. */
export function esStarterSharesEvent(wf: WorkflowIR, event: string): boolean {
  return (
    !!wf.eventSourced &&
    (wf.subscriptions ?? []).some((o) => o.event === event) &&
    (wf.creates ?? []).some(
      (c) => c.triggerKind === "event" && c.eventRef === event && !!c.eventBinding,
    )
  );
}

/** The path `correlation` reads off the event (`e.item` → `item`), or
 *  `undefined` for an expression that is not a plain field path.  With no `by`
 *  the key is the event field named like the correlation field. */
function keyPath(
  wf: WorkflowIR,
  correlation: ExprIR | undefined,
  param: string,
): string | undefined {
  if (!correlation) return wf.correlationField;
  const segments: string[] = [];
  let e = correlation;
  while (e.kind === "member") {
    segments.unshift(e.member);
    e = e.receiver;
  }
  return e.kind === "ref" && e.name === param ? segments.join(".") : undefined;
}

/** True when `wf` keeps instances, starts on `event` and reacts to it: its
 *  starter leaves an instance that exists alone. */
export function starterSharesEvent(wf: WorkflowIR, event: string): boolean {
  return (
    !isStatelessWorkflow(wf) &&
    (wf.subscriptions ?? []).some((o) => o.event === event) &&
    (wf.creates ?? []).some(
      (c) => c.triggerKind === "event" && c.eventRef === event && !!c.eventBinding,
    )
  );
}

/** The `on` subscriptions the starter `sub` runs, in declaration order, when
 *  its event's key already has an instance.  Each is part of the starter's
 *  listener and is no listener of its own (`isContinuation`).  A reactor that
 *  reads its key from another field of the event names another instance, so it
 *  stays its own listener. */
export function continuations(
  wf: WorkflowIR,
  sub: EventSubscriptionIR,
  subs: readonly EventSubscriptionIR[],
): EventSubscriptionIR[] {
  if (sub.trigger !== "create" || !starterSharesEvent(wf, sub.event)) return [];
  const keyOf = (s: EventSubscriptionIR): string | undefined =>
    keyPath(
      wf,
      subscriptionHandler(wf, s, subscriptionOrdinal(s, subs, true))?.correlation,
      s.param,
    );
  const key = keyOf(sub);
  if (key === undefined) return [];
  return subs.filter(
    (s) =>
      !s.projection &&
      s.workflow === sub.workflow &&
      s.trigger === "on" &&
      s.event === sub.event &&
      keyOf(s) === key,
  );
}

/** True when the reactor `sub` runs inside its workflow's starter
 *  (`continuations`), so it has no delivery row and is not dispatched to. */
export function isContinuation(
  wf: WorkflowIR,
  sub: EventSubscriptionIR,
  subs: readonly EventSubscriptionIR[],
): boolean {
  return (
    sub.trigger === "on" &&
    subs.some(
      (s) =>
        !s.projection && s.workflow === sub.workflow && continuations(wf, s, subs).includes(sub),
    )
  );
}
