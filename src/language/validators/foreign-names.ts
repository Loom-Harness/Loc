// A declaration of another context is named with its context (`loom.foreign-name-unqualified`).
//
// Inside a context, a type, an `X id`, a projection's `from` / `join` and an
// `on(e: …)` subscription that name a declaration of ANOTHER context spell it
// `Context.Name`, so the dependency on that context is visible where it is
// used.  A bare name stays legal for a declaration of the enclosing context,
// for a root-level declaration (the shared kernel), for a built-in library
// declaration, and at system level, outside every context.  References a macro
// synthesises carry no source text of their own and are not checked.

import { type AstNode, AstUtils, type Reference, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { builtinDocumentOf } from "../builtin-libraries.js";
import { isBoundedContext, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The reference slots a foreign declaration is named in, by container type. */
const SLOTS: Readonly<Record<string, string>> = {
  NamedType: "target",
  IdType: "target",
  ProjectionJoin: "aggregate",
  Projection: "source",
  OnDecl: "event",
  ProjectionOn: "event",
};

export function checkForeignNames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const property = SLOTS[node.$type];
    if (!property || !node.$cstNode) continue;
    const ref = Reflect.get(node, property) as Reference<AstNode> | undefined;
    const target = ref?.ref;
    if (!ref || !target || ref.$refText.includes(".")) continue;
    const here = AstUtils.getContainerOfType(node, isBoundedContext);
    if (!here) continue;
    const home = AstUtils.getContainerOfType(target, isBoundedContext);
    if (!home || home.name === here.name || builtinDocumentOf(target)) continue;
    accept(
      "error",
      diagMessage("loom.foreign-name-unqualified", {
        name: ref.$refText,
        context: home.name,
        here: here.name,
      }),
      {
        node,
        property: property as never,
        code: "loom.foreign-name-unqualified",
        data: { context: home.name },
      },
    );
  }
}
