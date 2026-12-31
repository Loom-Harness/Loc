// A name several contexts declare, written where none of them is the enclosing one
// (`loom.ambiguous-name`).  Nothing there says which one is meant, and the first
// declaration of the model is no answer, so the message shows each spelling
// with its context.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { projectNodes } from "../composed-roots.js";
import {
  isAggregate,
  isBoundedContext,
  isColumnStep,
  isEnumDecl,
  isExistsExpr,
  isIdType,
  isNamedType,
  isUserBlock,
  isValueObject,
  type Model,
} from "../generated/ast.js";
import { localDeclarations, systemEnums } from "../local-decl.js";
import { inFrontendDecl } from "../ui-value-object.js";
import { modelContents } from "./model-contents.js";

const homeOf = (n: AstNode): string | undefined =>
  AstUtils.getContainerOfType(n, isBoundedContext)?.name;

/** The contexts of `declared`, what the bare `name` may mean, and the spelling of each,
 *  when there is more than one. */
export function ambiguity(name: string, declared: readonly AstNode[]) {
  const contexts = [...new Set(declared.flatMap((d) => homeOf(d) ?? []))];
  if (contexts.length < 2) return undefined;
  return {
    contexts: contexts.map((c) => `'${c}'`).join(", "),
    spellings: contexts.map((c) => `\`${c}.${name}\``).join(" or "),
  };
}

/** Refuse the bare `name` at `at` when `declared`, what it may mean, stands in more
 *  than one context.  True when it was refused. */
export function refuseAmbiguous(
  name: string,
  declared: readonly AstNode[],
  at: { readonly node: AstNode; readonly property: string },
  accept: ValidationAcceptor,
): boolean {
  const several = ambiguity(name, declared);
  if (!several) return false;
  accept(
    "error",
    diagMessage("loom.ambiguous-name", {
      name,
      contexts: several.contexts,
      spellings: several.spellings,
    }),
    {
      node: at.node,
      property: at.property as never,
      code: "loom.ambiguous-name",
    },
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

/** An `X id` of a page or a component names a row of one context's aggregate, so a name
 *  several declare is written with its context.  Any other type of a ui is
 *  `checkUiForeignTypes`'s. */
export function checkUiIdNames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isIdType(node) || !inFrontendDecl(node)) continue;
    const name = node.target?.$refText;
    if (!name || name.includes(".")) continue;
    const declared = projectNodes(node).filter((n) => isAggregate(n) && n.name === name);
    refuseAmbiguous(name, declared.toArray(), { node, property: "target" }, accept);
  }
}

/** `exists <Agg> as x where …` quantifies an aggregate of any context.  Its own
 *  context's declaration takes the bare name first; of two in other contexts neither
 *  does. */
export function checkExistsNames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isExistsExpr(node)) continue;
    const name = node.aggregate?.$refText;
    if (!name || name.includes(".") || localDeclarations(node, name).length > 0) continue;
    const declared = projectNodes(node).filter((n) => isAggregate(n) && n.name === name);
    refuseAmbiguous(name, declared.toArray(), { node, property: "aggregate" }, accept);
  }
}

/** The owner of a migration's column step (`Kind.offer -> deal`, `Order.total := 0`) is
 *  an aggregate or an enum of any context, read outside every one.  The bare name means
 *  an enum of the system itself where there is one. */
export function checkMigrationOwnerNames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isColumnStep(node)) continue;
    const name = node.owner?.$refText;
    if (!name || name.includes(".") || systemEnums(node, name).length > 0) continue;
    const declared = projectNodes(node).filter(
      (n) => (isAggregate(n) || isEnumDecl(n)) && n.name === name,
    );
    refuseAmbiguous(name, declared.toArray(), { node, property: "owner" }, accept);
  }
}
