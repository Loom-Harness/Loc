// The refusal of a query key or JSON field a route does not declare (RS-50).
//
// The node runtime answers it (`kit/node/platform/known-input.ts`, which a test
// holds to these codes); a frozen backend drops the key.  Only an HTTP request is
// refused: an event and a stored row may come from another version of the app.

import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import type { BoundedContextIR, CommandHandlerIR, QueryHandlerIR } from "../types/loom-ir.js";
import { handlerAction } from "../util/handler-action.js";
import { wireMask } from "../util/mask-of.js";
import { byIdRouteFind } from "../util/read-gates.js";
import { responseWireFor } from "../util/response-wire.js";

export const UNKNOWN_INPUT = {
  code: "field.unknown",
  /** The text a client shows; the answer's own message also lists what is accepted. */
  text: "{field} is not accepted here",
} as const;

/** The refusal of a field the record has and this route does not write. */
export const READ_ONLY_INPUT = {
  code: "field.read-only",
  text: "{field} cannot be set here",
} as const;

/** The fields of the aggregate `handler` writes that the refusal may name as
 *  fields of the record, though the route does not take them.
 *
 *  The refusal is the same for every caller, so it names only what every caller
 *  may know: a field of the response record with no mask.  An `internal` or
 *  `secret` field is not in the record, a masked one is dropped here, and both
 *  are refused as an unknown key is.  Behind a read gate only `id` and the row's
 *  version stay, whose names are the same in every model. */
export function readOnlyInputFields(
  handler: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
  /** The body fields the route takes. */
  taken: readonly string[],
): string[] {
  const action = handlerAction(handler, ctx);
  if (action?.kind !== "create" && action?.kind !== "operation") return [];
  const { aggregate } = action;
  const gate = byIdRouteFind(
    ctx.repositories.find((r) => r.aggregateName === aggregate.name),
  )?.requires;
  const open = !gate || (gate.kind === "literal" && gate.lit === "bool" && gate.value === "true");
  return responseWireFor(ctx.payloads, aggregate)
    .filter((f) => !wireMask(f) && (open || f.name === "id" || f.name === ROW_VERSION_FIELD))
    .map((f) => f.name)
    .filter((name) => !taken.includes(name));
}
