// Whether a command may be served: `isServedOperation`
// (`src/language/served-operation.ts`) asked of the lowered model, and
// `test/ir/plan/internal-command.test.ts` holds the two together.  `has handlers` writes a command and its
// handler for an `internal` operation, so a workflow, a listener, a timer or
// another handler can send it; no api may.  `has routes` leaves the command out
// (`src/macros/stdlib/scaffold/routes.macro.ts`); these are the names a route, a
// page or an api test written by hand is refused for.
//
// A `commandHandler` the author wrote is theirs to route, also when it calls an
// internal operation: that is how one is exposed on purpose.

import { upperFirst } from "../../util/naming.js";
import type { BoundedContextIR } from "../types/loom-ir.js";
import { isMacroEmitted } from "../types/origin.js";
import { type CommandBusContext, handlersOf } from "./command-bus.js";

/** `<Aggregate>.<operation>` of the internal operation whose scaffolded command
 *  `record` is, or undefined for a command an api may serve. */
export function internalCommandOf(
  ctx: CommandBusContext & Pick<BoundedContextIR, "aggregates">,
  record: string,
): string | undefined {
  const caught = new Set(handlersOf(ctx, record).map((b) => b.handler.name));
  for (const h of ctx.commandHandlers ?? []) {
    if (!caught.has(h.name) || !isMacroEmitted(h.origin)) continue;
    for (const s of h.statements) {
      if (s.kind !== "op-call") continue;
      const op = ctx.aggregates
        .find((a) => a.name === s.aggName)
        ?.operations.find((o) => o.name === s.op);
      if (op?.visibility === "internal") return `${s.aggName}.${s.op}`;
    }
  }
  return undefined;
}

/** The internal operation a caller means by `name`, spelled as an api or a route
 *  would spell it (`markPaid`, `markPaidOrder`, `MarkPaidOrder`): the reason to
 *  give where the name answers nothing. */
export function internalOperationNamed(
  contexts: readonly Pick<BoundedContextIR, "aggregates">[],
  name: string,
): string | undefined {
  const asked = upperFirst(name);
  for (const agg of contexts.flatMap((c) => c.aggregates)) {
    for (const op of agg.operations) {
      const own = upperFirst(op.name);
      if (op.visibility === "internal" && (asked === own || asked === `${own}${agg.name}`))
        return `${agg.name}.${op.name}`;
    }
  }
  return undefined;
}
