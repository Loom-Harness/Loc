// Which declaration an event name stands for.
//
// Two contexts may declare one event name, so a fact that looks across contexts
// or deployables compares the event's KEY, `<Context>.<Event>`: the type its
// broker envelope carries.  A listener's key comes from its reference
// (`eventContext`, the listener's own context when it names none).
//
// Inside one deployable a name is enough: where it holds two events of one name,
// its view names both by context (`src/ir/plan/shared-names.ts`).  `eventHomes`
// says which declaration a name is.

import type {
  BoundedContextIR,
  DeployableIR,
  EventIR,
  SystemIR,
  UiIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { mergedFrom } from "./merge-contexts.js";
import { declaredEvent, qualifiedEvent } from "./view-names.js";

/** `<Context>.<Event>`. */
export const eventKey = qualifiedEvent;

/** What a durably delivered event is called wherever it is kept, by the name the code of
 *  `hosted`'s deployable gives it: its key, always.  A name that depended on what else the
 *  deployable holds would change under the rows, claims and destinations that hold it. */
export function storedEventNames(hosted: readonly BoundedContextIR[]): (event: string) => string {
  const contexts = hosted.flatMap(mergedFrom);
  const reached = contexts.flatMap((c) =>
    (c.foreignTypes ?? []).flatMap((f) => f.events.map((e) => [e.name, f.context] as const)),
  );
  const own = contexts.flatMap((c) => c.events.map((e) => [e.name, c.name] as const));
  const homes = new Map([...reached, ...own]);
  return (event) => {
    const home = homes.get(event);
    if (home === undefined) throw new Error(`no context declares the stored event '${event}'`);
    return eventKey(home, event);
  };
}

/** An event as a listener names it. */
export interface HeardEvent {
  readonly event: string;
  /** The context that declares it, where that is not the listener's own. */
  readonly eventContext?: string;
}

/** The key of the event a listener of context `listener` names. */
export const heardKey = (h: HeardEvent, listener: string): string =>
  eventKey(h.eventContext ?? listener, h.event);

/** The events `wf` reacts to or starts on. */
function heardByWorkflow(wf: WorkflowIR): HeardEvent[] {
  return [
    ...(wf.subscriptions ?? []),
    ...(wf.creates ?? []).flatMap((c) =>
      c.triggerKind === "event" && c.eventRef
        ? [{ event: c.eventRef, ...(c.eventContext ? { eventContext: c.eventContext } : {}) }]
        : [],
    ),
  ];
}

const reacted = (ctx: Pick<BoundedContextIR, "workflows">): HeardEvent[] =>
  (ctx.workflows ?? []).flatMap(heardByWorkflow);

/** Every event a listener of `ctx` hears, as it names it: reactors, event-started
 *  `create`s and projection folds. */
export const heardIn = (ctx: Pick<BoundedContextIR, "workflows" | "projections">): HeardEvent[] => [
  ...reacted(ctx),
  ...(ctx.projections ?? []).flatMap((p) => p.handlers),
];

/** The keys of the events `ctx`'s workflows react to or start on. */
export const reactedEvents = (ctx: BoundedContextIR): Set<string> =>
  new Set(reacted(ctx).map((h) => heardKey(h, ctx.name)));

/** The keys of every event a listener of `ctx` hears. */
export const listenedEvents = (ctx: BoundedContextIR): Set<string> =>
  new Set(heardIn(ctx).map((h) => heardKey(h, ctx.name)));

/** The events the channels of `ctx` that `of` picks carry, by key.  A channel carries events of its
 *  own context only. */
export const carriedKeys = (
  ctx: Pick<BoundedContextIR, "name" | "channels">,
  of: (ch: BoundedContextIR["channels"][number]) => boolean,
): Set<string> =>
  new Set(
    (ctx.channels ?? []).filter(of).flatMap((ch) => ch.carries.map((e) => eventKey(ctx.name, e))),
  );

/** Every event of `contexts`, by key. */
export const eventsByKey = (contexts: readonly BoundedContextIR[]): Map<string, EventIR> =>
  new Map(contexts.flatMap((c) => c.events.map((e) => [eventKey(c.name, e.name), e] as const)));

/** The hosted contexts that declare an event `name`, in declaration order.  A
 *  timer's `for:` takes a bare name only, so this is a search by name: one answer
 *  is the event it means, and two are refused (`loom.timer-event-shape`).
 *  Two of one declared name are two, whatever the phase calls them. */
export const hostedDeclarers = (
  name: string,
  subdomains: readonly SystemIR["subdomains"][number][],
  deployables: readonly Pick<DeployableIR, "contextNames">[],
): string[] =>
  subdomains
    .flatMap((s) => s.contexts)
    .filter((c) => c.events.some((e) => declaredEvent(e.name) === declaredEvent(name)))
    .map((c) => c.name)
    .filter((c) => deployables.some((d) => d.contextNames.includes(c)));

/** The uis whose browsers hear `dep`: those it serves itself, and those of a
 *  frontend that targets it. */
function relayedUis(
  sys: Pick<SystemIR, "deployables" | "uis">,
  dep: Pick<DeployableIR, "name">,
): UiIR[] {
  const names = sys.deployables
    .filter((front) => front.name === dep.name || front.targetName === dep.name)
    .flatMap((front) =>
      front.hostedUiNames.length > 0 ? front.hostedUiNames : front.uiName ? [front.uiName] : [],
    );
  return (sys.uis ?? []).filter((u) => names.includes(u.name));
}

/** The keys of the events the browsers of `dep` listen to. */
export const relayedEvents = (
  sys: Pick<SystemIR, "deployables" | "uis">,
  dep: Pick<DeployableIR, "name">,
): Set<string> => new Set(relayedTo(sys, dep).map((h) => eventKey(h.eventContext, h.event)));

/** The same events, as the browsers name them. */
export const relayedTo = (
  sys: Pick<SystemIR, "deployables" | "uis">,
  dep: Pick<DeployableIR, "name">,
): Required<HeardEvent>[] =>
  relayedUis(sys, dep).flatMap((u) =>
    (u.notifications ?? []).map((n) => ({ event: n.eventType, eventContext: n.contextName })),
  );

/** The context each event name stands for on the deployable `dep`: the one that
 *  declares it among those it hosts, else the one a listener names, else the one
 *  a browser it serves names.  A name none of them uses is not listed. */
export function eventHomes(
  sys: Pick<SystemIR, "deployables" | "uis" | "subdomains">,
  dep: DeployableIR,
): Map<string, string> {
  const hosted = sys.subdomains
    .flatMap((s) => s.contexts)
    .filter((c) => dep.contextNames.includes(c.name));
  const homes = new Map<string, string>();
  const add = (context: string, name: string): void => {
    if (!homes.has(name)) homes.set(name, context);
  };
  for (const c of hosted) for (const e of c.events) add(c.name, e.name);
  for (const c of hosted) for (const h of heardIn(c)) add(h.eventContext ?? c.name, h.event);
  for (const h of relayedTo(sys, dep)) add(h.eventContext, h.event);
  return homes;
}
