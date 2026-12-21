// A callable's header gates (`create(…) requires a requires b { … }`) as the
// leading `requires` statements they mean.  The header is the only place a
// gate is written (`loom.requires-in-body`), and each clause runs exactly as a
// leading body `requires` would: same environment, same lowering, same
// position ahead of the body.  Building the statements and lowering them with
// the body keeps the one lowering path a gate has always had.

import type {
  CommandHandler,
  Create,
  Destroy,
  QueryHandler,
  RequiresStmt,
  Statement,
} from "../../language/generated/ast.js";

/** The header gates of `node`, followed by its body. */
export function gatedBody(node: Create | Destroy | CommandHandler | QueryHandler): Statement[] {
  const gates = node.gates.map(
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
