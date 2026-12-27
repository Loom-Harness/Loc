// The refusal of a query key or JSON field a route does not declare (RS-50).
//
// The node runtime answers it (`kit/node/platform/known-input.ts`, which a test
// holds to these codes); a frozen backend drops the key.  Only an HTTP request is
// refused: an event and a stored row may come from another version of the app.

import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import type { BoundedContextIR, CommandHandlerIR, QueryHandlerIR } from "../types/loom-ir.js";
import { handlerAction } from "../util/handler-action.js";
import { wireMask } from "../util/mask-of.js";
import { responseWireFor } from "../util/response-wire.js";
import { admitsAnonymous } from "./anonymous-gates.js";
import type { EntrySurface } from "./entry-surface.js";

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
 *  fields of the record, though the route of `api` that reaches it does not take
 *  them.
 *
 *  The refusal is the same for every caller, so it names only what every caller
 *  of the route may read: a field of the response record with no mask, on an
 *  aggregate whose by-id read is served without a gate, and without sign-in when
 *  this route is.  An `internal` or `secret` field is not in the record and a
 *  masked one is dropped here, so each is refused as an unknown key is.  Where
 *  the read is narrower than the route only `id` and the row's version stay,
 *  whose names are the same in every model. */
export function readOnlyInputFields(
  handler: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
  /** The body fields the route takes. */
  taken: readonly string[],
  api: string,
  /** What the deployable that serves the route answers, and to whom. */
  surface: EntrySurface,
): string[] {
  const action = handlerAction(handler, ctx);
  if (action?.kind !== "create" && action?.kind !== "operation") return [];
  const { aggregate } = action;
  const http = surface.entries.filter((e) => e.trigger.via === "http");
  const own = http.filter((e) => e.owner.api === api && e.owner.handler === handler.name);
  const signedIn = own.length > 0 && own.every((e) => e.principal === "caller");
  const read = http.some(
    (e) =>
      e.kind === "getById" &&
      e.owner.context === ctx.name &&
      e.owner.aggregate === aggregate.name &&
      (e.gates.length === 0 || admitsAnonymous(e.gates)) &&
      (signedIn || e.principal === "anonymous"),
  );
  return responseWireFor(ctx.payloads, aggregate)
    .filter((f) => !wireMask(f) && (read || f.name === "id" || f.name === ROW_VERSION_FIELD))
    .map((f) => f.name)
    .filter((name) => !taken.includes(name));
}
