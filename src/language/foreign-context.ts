// The context a name reaches another context's declaration through.

import { type AstNode, AstUtils } from "langium";
import { builtinDocumentOf } from "./builtin-libraries.js";
import { type BoundedContext, isBoundedContext } from "./generated/ast.js";

/** The context a reference written in `here` names to reach `decl`: absent for a
 *  declaration of `here` itself, of the root or of a built-in library, which a
 *  context sees by its bare name.  `here` is undefined outside every context. */
export function foreignContextOf(
  decl: AstNode | undefined,
  here: BoundedContext | undefined,
): { context?: string } {
  const home = decl && AstUtils.getContainerOfType(decl, isBoundedContext);
  if (!home || home.name === here?.name || builtinDocumentOf(home)) return {};
  return { context: home.name };
}
