// How hand-written code raises an event on this backend: the type its `emit` takes and
// the check behind it, both spelled from the plan fact (`raisableEvents`).

import type { AggregateIR } from "../../ir/types/loom-ir.js";
import { eventIdent } from "../../ir/util/view-names.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { aggregateBaseModule } from "./layout.js";
import { T, TT } from "./ts-symbols.js";

const names = (events: readonly string[]): string =>
  `[${events.map((e) => JSON.stringify(e)).join(", ")}]`;

/** The type of an event a hand-written body may raise. */
export const raisableType = (events: readonly string[]): string =>
  events.length === 0
    ? "never"
    : events.map((name) => `${TT.Events}.${eventIdent(name)}`).join(" | ");

/** `event`, checked against `events` for a body that cast its way past the type. */
export const raisableCall = (owner: string, events: readonly string[], event: string): string =>
  `${T.raisable}(${JSON.stringify(owner)}, ${names(events)}, ${event})`;

/** The static of an aggregate's generated base that hands its save the raised events. */
export const DRAIN = "drainEvents";

/** The drain of a base with hand-written operations.  It reads the buffer itself: a
 *  subclass may override `pullEvents`, and may put an event in the buffer without
 *  `_raiseEvent`. */
export const drainLines = (owner: string, cls: string, events: readonly string[]): string[] => [
  `  static ${DRAIN}(aggregate: ${cls}): ${TT.Events}.DomainEvent[] {`,
  "    const pendingEvents = aggregate._events;",
  "    aggregate._events = [];",
  `    return ${T.drained}(${JSON.stringify(owner)}, ${names(events)}, pendingEvents);`,
  "  }",
  "",
];

/** The events `row`, an instance of `agg`, raised, taken off it for its save. */
export const pulledEvents = (agg: Pick<AggregateIR, "name" | "operations">, row: string): string =>
  agg.operations.some((o) => o.extern)
    ? `${ref(tsNamed(aggregateBaseModule(agg.name), `${agg.name}Base`))}.${DRAIN}(${row})`
    : `${row}.pullEvents()`;
