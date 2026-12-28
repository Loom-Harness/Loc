// The `observe onRead | onDisclose` members that reach a served shape.
//
// A read observer runs at the response, after filters, gates and masks, and has
// no host row: its body reads `served`.  One declared on a context (by hand, or
// by a capability the context takes) reaches every shape the context serves:
// its aggregates, projections and workflow instances.  One declared on an
// aggregate reaches that aggregate's rows wherever they are served.
//
// The two lists add up, and an observer reached both ways runs once: observers
// are compared by what they do, never by the capability that brought them, so
// a context that is `disclosureAudited` and an aggregate in it that is
// `readAudited` record one disclosure per row, not two.
//
// `test/system/observer-plan-census.test.ts` forbids any generator, platform
// package or the system composer from reading `readObservers` itself.

import { storedEventField } from "../../util/builtin-aggregates.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ReadEventIR,
  ReadObserverIR,
} from "../types/loom-ir.js";
import { walkStmtsDeep } from "../util/walk.js";

/** A shape an answer serves rows of. */
export interface ServedShape {
  readonly kind: "aggregate" | "projection" | "workflow";
  readonly name: string;
}

/** The context that declares the shape asked about.  `mergeContexts` gives a
 *  view of several contexts, on which an observer of one would seem to reach
 *  its neighbours' shapes, so a merge is refused: by the type, and by a throw
 *  where it is passed on as a plain context. */
export type DeclaringContext = Pick<BoundedContextIR, "name" | "readObservers" | "aggregates"> & {
  readonly mergedFrom?: undefined;
};

function refuseMerged(ctx: DeclaringContext): void {
  const merged = ctx.mergedFrom as readonly { name: string }[] | undefined;
  if (merged)
    throw new Error(
      `read observers: asked of a merge of ${merged.map((c) => c.name).join(", ")}; ask the context that declares the shape`,
    );
}

/** Every read observer `ctx` or one of its aggregates declares, each with the
 *  aggregate it is written on (none for the context's own). */
export function declaredReadObservers(
  ctx: DeclaringContext,
): { observer: ReadObserverIR; aggregate?: AggregateIR }[] {
  refuseMerged(ctx);
  return [
    ...(ctx.readObservers ?? []).map((observer) => ({ observer })),
    ...ctx.aggregates.flatMap((aggregate) =>
      (aggregate.readObservers ?? []).map((observer) => ({ observer, aggregate })),
    ),
  ];
}

/** True when any read observer is declared in `ctx`. */
export function hasReadObservers(ctx: DeclaringContext): boolean {
  return declaredReadObservers(ctx).length > 0;
}

/** The aggregates `o` appends a row of, each once. */
export function readObserverAppendTargets(o: ReadObserverIR): string[] {
  const out = new Set<string>();
  for (const root of o.body) {
    walkStmtsDeep(root, (s) => {
      if (s.kind === "append") out.add(s.aggName);
    });
  }
  return [...out];
}

/** What an observer does, without where it was written or what brought it. */
const effectOf = (o: ReadObserverIR): string =>
  JSON.stringify([o.tags ?? [], o.guard ?? null, o.body], (key, value) =>
    key === "origin" ? undefined : value,
  );

/** Whether a read of a row of `agg` fires `event`.  A built-in store's rows are the
 *  runtime's record and fire none, so a read of the trail never adds to it.  A dead
 *  letter holds an event of the context, and showing that is a disclosure. */
const fires = (agg: AggregateIR, event: ReadEventIR): boolean =>
  !agg.builtin || (event === "disclose" && storedEventField(agg) !== undefined);

/** The read observers that fire at `event` for a row of `shape`, the context's
 *  first, each effect once. */
export function readObserversAt(
  ctx: DeclaringContext,
  shape: ServedShape,
  event: ReadEventIR,
): readonly ReadObserverIR[] {
  refuseMerged(ctx);
  const agg =
    shape.kind === "aggregate" ? ctx.aggregates.find((a) => a.name === shape.name) : undefined;
  if (agg && !fires(agg, event)) return [];
  const seen = new Set<string>();
  return [...(ctx.readObservers ?? []), ...(agg?.readObservers ?? [])].filter((o) => {
    if (!o.events.includes(event)) return false;
    const effect = effectOf(o);
    if (seen.has(effect)) return false;
    seen.add(effect);
    return true;
  });
}

/** One observer of a context's reads: the event it fires at and the shapes it
 *  fires for, or every shape. */
export interface ReadObserverReach {
  readonly observer: ReadObserverIR;
  readonly event: ReadEventIR;
  readonly shapes: readonly string[] | "every";
  /** Shapes among `every` it does not fire for. */
  readonly except: readonly string[];
}

/** What the reads of `ctx` run: each observer once per event, with the shapes
 *  it reaches.  Two observers that do the same are one. */
export function readObserverReach(ctx: DeclaringContext): ReadObserverReach[] {
  refuseMerged(ctx);
  const out = new Map<string, { observer: ReadObserverIR; event: ReadEventIR; shapes: string[] }>();
  const silent = (event: ReadEventIR): string[] =>
    ctx.aggregates.filter((a) => fires(a, "disclose") && !fires(a, event)).map((a) => a.name);
  const every = new Set((ctx.readObservers ?? []).map(effectOf));
  const add = (observer: ReadObserverIR, event: ReadEventIR, shape?: string): void => {
    const key = `${event} ${effectOf(observer)}`;
    const seen = out.get(key) ?? { observer, event, shapes: [] };
    if (shape !== undefined) seen.shapes.push(shape);
    out.set(key, seen);
  };
  for (const { observer, aggregate } of declaredReadObservers(ctx)) {
    if (aggregate && (aggregate.builtin || aggregate.isAbstract || every.has(effectOf(observer))))
      continue;
    for (const event of observer.events) add(observer, event, aggregate?.name);
  }
  return [...out.values()].map((r) => {
    const all = every.has(effectOf(r.observer));
    return { ...r, shapes: all ? "every" : r.shapes, except: all ? silent(r.event) : [] };
  });
}
