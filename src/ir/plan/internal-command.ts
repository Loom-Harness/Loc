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
import type { AggregateIR, BoundedContextIR, OperationIR } from "../types/loom-ir.js";
import { isMacroEmitted } from "../types/origin.js";
import { type CommandBusContext, handlersOf } from "./command-bus.js";

type Actions = Pick<AggregateIR, "name" | "operations" | "creates" | "destroys">;

const internalOf = (agg: Actions): { op: OperationIR; spelled: string }[] =>
  [...agg.operations, ...agg.creates, ...agg.destroys]
    .filter((op) => op.visibility === "internal")
    .map((op) => ({ op, spelled: `${agg.name}.${op.name}` }));

/** The internal operation, create or destroy `agg` itself calls `name`
 *  (`create` and `destroy` for the unnamed ones), spelled `<Aggregate>.<name>`:
 *  why a page or a ui test that names it finds nothing. */
export function internalActionOf(agg: Actions, name: string): string | undefined {
  return internalOf(agg).find(({ op }) => op.name === name)?.spelled;
}

/** `<Aggregate>.<operation>` of the internal operation, create or destroy whose
 *  scaffolded command `record` is, or undefined for a command an api may
 *  serve. */
export function internalCommandOf(
  ctx: CommandBusContext & Pick<BoundedContextIR, "aggregates">,
  record: string,
): string | undefined {
  const caught = new Set(handlersOf(ctx, record).map((b) => b.handler.name));
  for (const h of ctx.commandHandlers ?? []) {
    if (!caught.has(h.name) || !isMacroEmitted(h.origin)) continue;
    for (const s of h.statements) {
      if (s.kind !== "op-call" && s.kind !== "factory-let" && s.kind !== "repo-delete") continue;
      const agg = ctx.aggregates.find((a) => a.name === s.aggName);
      const found = (agg ? internalOf(agg) : []).find(({ op }) => {
        if (s.kind === "op-call") return op.kind === "mutate" && op.name === s.op;
        // The scaffold names the handler of a create after it (`PlaceOrder`).
        if (s.kind === "factory-let")
          return op.kind === "create" && h.name === `${upperFirst(op.name)}${s.aggName}`;
        return op.kind === "destroy" && op.canonical;
      });
      if (found) return found.spelled;
    }
  }
  return undefined;
}

/** The internal operation, create or destroy a caller means by `name`, spelled
 *  as an api or a route would spell it (`markPaid`, `markPaidOrder`,
 *  `CreateOrder`): the reason to give where the name answers nothing.  A bare
 *  `create` or `destroy` names no aggregate, so it names none of them. */
export function internalOperationNamed(
  contexts: readonly { readonly aggregates: readonly Actions[] }[],
  name: string,
): string | undefined {
  const asked = upperFirst(name);
  for (const agg of contexts.flatMap((c) => c.aggregates)) {
    for (const { op, spelled } of internalOf(agg)) {
      const own = upperFirst(op.name);
      if (asked === `${own}${agg.name}` || (op.kind === "mutate" && asked === own)) return spelled;
    }
  }
  return undefined;
}
