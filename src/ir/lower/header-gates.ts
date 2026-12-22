// A callable's header gates (`create(…) requires a requires b { … }`) as the
// leading `requires` statements they mean.  The header is the only place a
// gate is written (`loom.requires-in-body`), and each clause runs exactly as a
// leading body `requires` would: same environment, same lowering, same
// position ahead of the body.  Building the statements and lowering them with
// the body keeps the one lowering path a gate has always had.
//
// A `rateLimited(…)` conjunct is not a statement: it lowers into the
// declaration's `rateLimit` (`lower-rate-limit.ts`), and the other conjuncts of
// its clause stay gates.

import type {
  CommandHandler,
  Create,
  Destroy,
  Expression,
  QueryHandler,
  RequiresStmt,
  Statement,
  WorkflowCreateDecl,
} from "../../language/generated/ast.js";
import { splitRateGate } from "../../language/rate-limit.js";

type Gated = Create | Destroy | CommandHandler | QueryHandler | WorkflowCreateDecl;

/** The predicates a callable's header states, in clause order. */
export function headerGates(node: Gated): Expression[] {
  return node.gates.flatMap((g) => splitRateGate(g).rest);
}

/** The header gates of `node`, followed by its body. */
export function gatedBody(node: Create | Destroy | CommandHandler | QueryHandler): Statement[] {
  const gates = headerGates(node).map(
    (expr, i): RequiresStmt => ({
      $type: "RequiresStmt",
      expr,
      $container: node,
      $containerProperty: "gates",
      $containerIndex: i,
    }),
  );
  return [...gates, ...node.body];
}
