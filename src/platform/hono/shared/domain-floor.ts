// The node half of the domain-floor gate: `hasDomainFloorMessages` sees
// invariants, operation preconditions and orchestration preconditions; node
// also renders a named `precondition` in a canonical create body with the
// coded `DomainError` arguments, so the kernel class and the routes' errors[]
// arm must follow it too.

import {
  type DomainFloorHost,
  hasDomainFloorAnswer,
  hasDomainFloorMessages,
} from "../../../generator/_i18n/domain-floor.js";
import type { BoundedContextIR } from "../../../ir/types/loom-ir.js";
import { createBodyStatements } from "../../../ir/util/op-gates.js";
import { walkStmtsDeep } from "../../../ir/util/walk.js";

function createBodiesNameARule(ctx: DomainFloorHost): boolean {
  let found = false;
  for (const agg of ctx.aggregates) {
    for (const top of createBodyStatements(agg)) {
      walkStmtsDeep(top, (n) => {
        if (n.kind === "precondition" && n.message !== undefined) found = true;
      });
    }
  }
  return found;
}

/** `hasDomainFloorMessages` plus the create bodies: gates the coded
 *  `DomainError` constructor. */
export function nodeHasDomainFloorMessages(ctx: DomainFloorHost): boolean {
  return hasDomainFloorMessages(ctx) || createBodiesNameARule(ctx);
}

/** `hasDomainFloorAnswer` plus the create bodies: gates the routes' errors[]
 *  arm. */
export function nodeHasDomainFloorAnswer(
  ctx: DomainFloorHost & Pick<BoundedContextIR, "valueObjects">,
): boolean {
  return hasDomainFloorAnswer(ctx) || createBodiesNameARule(ctx);
}
