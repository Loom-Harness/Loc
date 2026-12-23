// The names an event-sourced aggregate's stream read keeps for itself
// (`src/util/event-stream.ts`).
//
//   loom.event-stream-name-reserved  — a declaration named `<Aggregate>Event`
//       beside an event-sourced aggregate: the name is the built-in union its
//       stream reads as.
//   loom.event-stream-field-reserved — an event the aggregate folds declares a
//       field `occurredAt` or `version`: every stream element carries those two
//       members beside the event's own fields.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { EVENT_STREAM_META_NAMES, eventStreamUnionName } from "../../util/event-stream.js";
import { eventStreamAggregateNamed, isEventSourcedAst } from "../event-stream-ast.js";
import {
  type Aggregate,
  isAggregate,
  isApply,
  isBoundedContext,
  isEventDecl,
  type Model,
} from "../generated/ast.js";
import { isAuthorsDeclaration } from "../macro-origin.js";
import { modelContents } from "./model-contents.js";

export function checkEventStreamNames(model: Model, accept: ValidationAcceptor): void {
  for (const ctx of modelContents(model)) {
    if (!isBoundedContext(ctx)) continue;
    for (const m of ctx.members) {
      const name = (m as { name?: unknown }).name;
      // The toolchain's own splice under this name is the built-in union itself.
      if (typeof name !== "string" || !isAuthorsDeclaration(m)) continue;
      const agg = eventStreamAggregateNamed(name, m);
      if (!agg) continue;
      accept(
        "error",
        diagMessage("loom.event-stream-name-reserved", { name, aggregate: agg.name }),
        { node: m, property: "name" as never, code: "loom.event-stream-name-reserved" },
      );
    }
    const reported = new Set<string>();
    for (const agg of ctx.members.filter(
      (m): m is Aggregate => isAggregate(m) && isEventSourcedAst(m),
    )) {
      for (const ap of agg.members.filter(isApply)) {
        const ev = ap.event?.ref;
        if (!isEventDecl(ev) || reported.has(ev.name)) continue;
        reported.add(ev.name);
        for (const f of ev.fields) {
          if (!EVENT_STREAM_META_NAMES.has(f.name)) continue;
          accept(
            "error",
            diagMessage("loom.event-stream-field-reserved", {
              event: ev.name,
              field: f.name,
              aggregate: agg.name,
              union: eventStreamUnionName(agg.name),
            }),
            { node: f, property: "name", code: "loom.event-stream-field-reserved" },
          );
        }
      }
    }
  }
}
