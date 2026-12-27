// The `internal` operation an unanswered name is after: a route or a page that
// names one gets that reason, not "check the spelling".

import { upperFirst } from "../../util/naming.js";
import type { BoundedContextIR } from "../types/loom-ir.js";

/** `<Aggregate>.<operation>` of the internal operation that `name` spells as an
 *  api would (`markPaid`, `markPaidOrder`, `MarkPaidOrder`), if there is one. */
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
