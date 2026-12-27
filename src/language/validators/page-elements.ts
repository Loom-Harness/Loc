// A built-in page element is written with braces, `Button { "Go", onClick: go }`.
// With parentheses it parses as a call, and the rules of an element's arguments
// do not see a call.

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isWalkerPrimitive } from "../../util/walker-primitive-names.js";
import {
  isCallSuffix,
  isComponent,
  isNameRef,
  isPostfixChain,
  isUi,
  type Model,
} from "../generated/ast.js";
import { isLinkPosition, pageLinkShape, resolvePageLink } from "../page-link.js";
import { modelContents } from "./model-contents.js";

/** A suggestion longer than this is left to the quick fix. */
const SHOWN = 80;

export function checkPageElements(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPostfixChain(node) || !isNameRef(node.head)) continue;
    const call = node.suffixes[0];
    const name = node.head.name;
    if (!call || !isCallSuffix(call) || !isWalkerPrimitive(name)) continue;
    if (!AstUtils.getContainerOfType(node, (n) => isUi(n) || isComponent(n))) continue;
    // `to: Chart()` is a link to a page that shares an element's name.
    if (resolvePageLink(node)) continue;
    // `to: Chart()` with no such page: the link is refused (`loom.link-unknown-page`).
    if (isLinkPosition(node) && pageLinkShape(node) && AstUtils.getContainerOfType(node, isUi))
      continue;
    const inner = call.$cstNode?.text.slice(1, -1).trim();
    const braces = inner ? `${name} { ${inner} }` : `${name} {}`;
    accept(
      "error",
      diagMessage("loom.page-element-parentheses", {
        braces: braces.length <= SHOWN && !braces.includes("\n") ? braces : `${name} { … }`,
      }),
      {
        node,
        code: "loom.page-element-parentheses",
        ...(inner === undefined || node.suffixes.length > 1
          ? {}
          : { data: { suggestion: braces } }),
      },
    );
  }
}
