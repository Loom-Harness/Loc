// The built-in `<Aggregate>Event` union over the AST (`src/util/event-stream.ts`).
//
// The macro layer splices the union into a context that names it
// (`src/macros/stdlib/event-stream-union.ts`); the validators read here which
// declaration is that union and which declarations collide with its name.

import { eventStreamUnionName } from "../util/event-stream.js";
import {
  type Aggregate,
  isAggregate,
  isBoundedContext,
  isPayloadDecl,
  type PayloadDecl,
} from "./generated/ast.js";

/** True when `agg` keeps its state as an event stream. */
export function isEventSourcedAst(agg: Aggregate): boolean {
  return agg.persistedAs === "eventLog" && !agg.isAbstract;
}

/** The event-sourced aggregate of `node`'s context whose built-in union is
 *  named `name`, if any. */
export function eventStreamAggregateNamed(
  name: string,
  node: { $container?: unknown },
): Aggregate | undefined {
  const ctx = node.$container;
  if (!isBoundedContext(ctx)) return undefined;
  return ctx.members.find(
    (m): m is Aggregate =>
      isAggregate(m) && isEventSourcedAst(m) && eventStreamUnionName(m.name) === name,
  );
}

/** The aggregate whose built-in `<Aggregate>Event` union `decl` is: a spliced
 *  named union (no source text) beside the event-sourced aggregate it names. */
export function eventStreamUnionAggregate(decl: unknown): Aggregate | undefined {
  if (!isPayloadDecl(decl) || decl.variants.length === 0 || decl.$cstNode) return undefined;
  return eventStreamAggregateNamed((decl as PayloadDecl).name, decl);
}
