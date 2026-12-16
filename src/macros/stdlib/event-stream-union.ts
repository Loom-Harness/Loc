// The built-in `<Aggregate>Event` union of an event-sourced aggregate
// (`src/util/event-stream.ts`).
//
// An event-sourced aggregate's stored events read as one union whose arms are
// the events its appliers fold: `payload AccountEvent = Opened or Deposited |
// Withdrawn`.  It is real AST, spliced into the aggregate's context, so the
// stream read types, lowers and renders through the ordinary named-union path.
//
// It is spliced only into a context that names it — a type reference spelled
// `<Aggregate>Event`, or an `events(…)` read through the aggregate's
// repository — so a model that never reads a stream carries no union, and its
// emitted output does not change.  An authored declaration of the name is
// refused (`loom.event-stream-name-reserved`), so the union never competes
// with one.

import { AstUtils } from "langium";
import { isEventSourcedAst } from "../../language/event-stream-ast.js";
import {
  type Aggregate,
  type BoundedContext,
  isAggregate,
  isApply,
  isMemberSuffix,
  isNamedType,
  isNameRef,
  isPostfixChain,
  isRepository,
  type PayloadDecl,
} from "../../language/generated/ast.js";
import { EVENT_STREAM_VERB, eventStreamUnionName } from "../../util/event-stream.js";
import { namedUnionPayload } from "../api/index.js";

/** The event names `agg`'s appliers fold, in declaration order, once each. */
function foldedEvents(agg: Aggregate): string[] {
  const out: string[] = [];
  for (const m of agg.members ?? []) {
    if (!isApply(m)) continue;
    const name = m.event?.$refText;
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** The `<Aggregate>Event` unions `ctx` needs: one for every event-sourced
 *  aggregate whose union the context names and does not declare. */
export function eventStreamUnions(ctx: BoundedContext): PayloadDecl[] {
  const aggs = (ctx.members ?? []).filter(
    (m): m is Aggregate => isAggregate(m) && isEventSourcedAst(m),
  );
  if (aggs.length === 0) return [];
  const declared = new Set(
    (ctx.members ?? []).map((m) => (m as { name?: string }).name).filter(Boolean),
  );
  const named = new Set<string>();
  const readFrom = new Set<string>();
  for (const n of AstUtils.streamAllContents(ctx)) {
    if (isNamedType(n)) {
      const text = n.target?.$refText;
      if (text) named.add(text);
    } else if (isPostfixChain(n) && isNameRef(n.head)) {
      const first = n.suffixes[0];
      if (isMemberSuffix(first) && first.call && first.member === EVENT_STREAM_VERB)
        readFrom.add(n.head.name);
    }
  }
  const readAggs = new Set<string>();
  for (const m of ctx.members ?? []) {
    if (isRepository(m) && readFrom.has(m.name) && m.aggregate?.$refText)
      readAggs.add(m.aggregate.$refText);
  }
  const out: PayloadDecl[] = [];
  for (const agg of aggs) {
    const name = eventStreamUnionName(agg.name);
    if (declared.has(name)) continue;
    if (!named.has(name) && !readAggs.has(agg.name)) continue;
    const events = foldedEvents(agg);
    if (events.length > 0) out.push(namedUnionPayload(name, events));
  }
  return out;
}
