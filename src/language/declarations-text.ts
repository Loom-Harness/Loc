// What a file declares, as text: what the macros of another file read of it.

import { type AstNode, type CstNode, isCompositeCstNode, isLeafCstNode } from "langium";
import {
  isAssignOrCallStmt,
  isBodyProp,
  isComponent,
  isRequiresStmt,
  isStatement,
  isTestBlock,
  isTestE2E,
  type Model,
} from "./generated/ast.js";
import { PATCH_STMT_NAME } from "./patch-stmt.js";
import { SOFT_DELETE_FLAG } from "./soft-delete-flag.js";

const texts = new WeakMap<Model, string>();

/** The tokens of `root`'s file, without comments and without what stands inside a body:
 *  statements, tests, and the content of a page or a component. */
export function declarationsOf(root: Model): string {
  const known = texts.get(root);
  if (known !== undefined) return known;
  const tokens: string[] = [];
  const visit = (cst: CstNode, owner: AstNode | undefined): void => {
    if (cst.hidden) return;
    if (isLeafCstNode(cst)) {
      tokens.push(cst.text);
      return;
    }
    if (!isCompositeCstNode(cst)) return;
    const node = cst.astNode;
    if (node !== owner && isInsideBody(node)) return;
    for (const child of cst.content) visit(child, node);
  };
  if (root.$cstNode) visit(root.$cstNode, undefined);
  const text = tokens.join("\u0000");
  texts.set(root, text);
  return text;
}

function isInsideBody(node: AstNode): boolean {
  if (isStatement(node)) return !isReadByMacros(node);
  return (
    isBodyProp(node) ||
    isTestBlock(node) ||
    isTestE2E(node) ||
    (isComponent(node.$container) && node.$containerProperty === "body")
  );
}

/** The statements a macro looks for: a gate (`op-gate-params.ts`), the `patch` of an
 *  operation, and the assignment that deletes a record softly. */
function isReadByMacros(node: AstNode): boolean {
  return (
    isRequiresStmt(node) ||
    (isAssignOrCallStmt(node) &&
      (node.target?.head === PATCH_STMT_NAME || node.target?.head === SOFT_DELETE_FLAG))
  );
}
