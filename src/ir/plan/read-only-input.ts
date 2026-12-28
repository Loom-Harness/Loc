// Which fields a refused request body is told exist (RS-50, `unknown-input.ts`).

import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import {
  type AggregateIR,
  type BoundedContextIR,
  type CommandHandlerIR,
  exprUsesCurrentUser,
  type QueryHandlerIR,
} from "../types/loom-ir.js";
import { handlerAction } from "../util/handler-action.js";
import { wireMaskable } from "../util/mask-of.js";
import { responseWireFor } from "../util/response-wire.js";
import { admitsAnonymous } from "./anonymous-gates.js";
import type { EntrySurface } from "./entry-surface.js";
import { principalIdType, rowScope } from "./row-scope.js";

/** The fields of the aggregate `handler` writes that the refusal may name as
 *  fields of the record, though the route of `api` that reaches it does not take
 *  them.
 *
 *  The refusal is the same for every caller, so it names only what every caller
 *  of the route may read: a field of the response record with no mask, on an
 *  aggregate whose by-id read is served without a gate, without sign-in when
 *  this route is, and under no row rule that leaves some callers without a row.
 *  An `internal` or `secret` field is not in the record and a masked one is
 *  dropped here, so each is refused as an unknown key is.  Where the read is
 *  narrower than the route only `id` and the row's version stay, whose names
 *  are the same in every model. */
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
  const read =
    everyCallerMayReadRows(aggregate, ctx) &&
    http.some(
      (e) =>
        e.kind === "getById" &&
        e.owner.context === ctx.name &&
        e.owner.aggregate === aggregate.name &&
        (e.gates.length === 0 || admitsAnonymous(e.gates)) &&
        (signedIn || e.principal === "anonymous"),
    );
  return responseWireFor(ctx.payloads, aggregate)
    .filter((f) => !wireMaskable(f) && (read || f.name === "id" || f.name === ROW_VERSION_FIELD))
    .map((f) => f.name)
    .filter((name) => !taken.includes(name));
}

/** Whether no row rule keeps a caller from `agg`'s rows as such: no `deny`, a
 *  read level for every caller, and no filter that asks who the caller is.
 *  The tenant floor is no such rule: every caller has rows of their own. */
function everyCallerMayReadRows(agg: AggregateIR, ctx: BoundedContextIR): boolean {
  const scope = rowScope(agg, "read", ctx, principalIdType(undefined));
  return (
    !scope.deny &&
    scope.reachArms.some((a) => a.when.length === 0 && !exprUsesCurrentUser(a.rows)) &&
    !scope.base.some(exprUsesCurrentUser)
  );
}
