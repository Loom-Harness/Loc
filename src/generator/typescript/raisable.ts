// How hand-written code raises an event on this backend: the type its `emit` takes and
// the check behind it, both spelled from the plan fact (`raisableEvents`).

import { eventIdent } from "../../ir/util/view-names.js";
import { T, TT } from "./ts-symbols.js";

/** The type of an event a hand-written body may raise. */
export const raisableType = (events: readonly string[]): string =>
  events.length === 0
    ? "never"
    : events.map((name) => `${TT.Events}.${eventIdent(name)}`).join(" | ");

/** `event`, checked against `events` for a body that cast its way past the type. */
export const raisableCall = (owner: string, events: readonly string[], event: string): string =>
  `${T.raisable}(${JSON.stringify(owner)}, [${events.map((e) => JSON.stringify(e)).join(", ")}], ${event})`;
