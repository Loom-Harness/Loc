// A transport record a handler takes whole — a `payload` / `response` / `error`
// record, a named union, or a `command` / `query` record inside a list or an
// option.  A bare `command` / `query` param is not one of these: its route
// binds it field by field (`requestRecordFor`).

import type { BoundedContextIR, PayloadIR, TypeIR } from "../types/loom-ir.js";
import { requestRecordFor } from "./handler-contracts.js";

/** The declared record or event a parameter type names, through lists and
 *  options; undefined for every other type and for a field-bound record. */
export function wholeRecordName(type: TypeIR, ctx: BoundedContextIR): string | undefined {
  if (requestRecordFor(type, ctx)) return undefined;
  let t = type;
  while (t.kind === "array" || t.kind === "optional") t = t.kind === "array" ? t.element : t.inner;
  if (t.kind !== "entity") return undefined;
  switch (t.declKind) {
    case "payload":
    case "response":
    case "error":
    case "command":
    case "query":
    case "event":
      return t.name;
    default:
      return undefined;
  }
}

/** The same, resolved to its `payload`-family declaration. */
export function wholeRecord(type: TypeIR, ctx: BoundedContextIR): PayloadIR | undefined {
  const name = wholeRecordName(type, ctx);
  return name === undefined ? undefined : ctx.payloads.find((p) => p.name === name);
}
