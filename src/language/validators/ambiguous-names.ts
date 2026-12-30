// A name written outside every context that several contexts declare
// (`loom.ambiguous-name`).  Nothing at system level says which one is meant, and the
// first declaration of the model is no answer, so the message shows each spelling
// with its context.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { projectNodes } from "../composed-roots.js";
import {
  isAggregate,
  isBoundedContext,
  isEnumDecl,
  isIdType,
  isNamedType,
  isUserBlock,
  isValueObject,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

const homeOf = (n: AstNode): string | undefined =>
  AstUtils.getContainerOfType(n, isBoundedContext)?.name;

/** Refuse the bare `name` at `at` when `declared`, what it may mean, stands in more
 *  than one context.  True when it was refused. */
export function refuseAmbiguous(
  name: string,
  declared: readonly AstNode[],
  at: { readonly node: AstNode; readonly property: string },
  accept: ValidationAcceptor,
): boolean {
  const contexts = [...new Set(declared.flatMap((d) => homeOf(d) ?? []))];
  if (contexts.length < 2) return false;
  accept(
    "error",
    diagMessage("loom.ambiguous-name", {
      name,
      contexts: contexts.map((c) => `'${c}'`).join(", "),
      spellings: contexts.map((c) => `\`${c}.${name}\``).join(" or "),
    }),
    { node: at.node, property: at.property as never, code: "loom.ambiguous-name" },
  );
  return true;
}

/** A claim of the `user { }` block is typed for every context at once, so a type
 *  several contexts declare is named with its context.  A tenancy reads the tenant of
 *  a caller from such a claim. */
export function checkClaimTypeNames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const id = isIdType(node);
    if (!(id || isNamedType(node)) || !AstUtils.getContainerOfType(node, isUserBlock)) continue;
    const name = node.target?.$refText;
    if (!name || name.includes(".")) continue;
    const declared = projectNodes(node).filter(
      (n) =>
        (id ? isAggregate(n) : isEnumDecl(n) || isValueObject(n)) &&
        (n as { name?: string }).name === name,
    );
    refuseAmbiguous(name, declared.toArray(), { node, property: "target" }, accept);
  }
}
