// The access word of a field stands on the field's own line.
//
//   note: string internal
//   total: int
//
// Line breaks carry no meaning, so this reads `internal total: int`: the word an
// author put behind `note` hides `total` and leaves `note` served, without a
// word.  Written that way it is an error, which names what the word landed on.
// `private` and `internal` in front of an operation keep the same rule.  A node a macro wrote
// has no text, so nothing is asked of it.

import { type AstNode, GrammarUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type Create,
  type Destroy,
  isAdapterParam,
  isCreate,
  isDestroy,
  isOperation,
  isProperty,
  type Model,
  type Operation,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

const isMarkedAction = (node: AstNode): node is Operation | Create | Destroy =>
  isOperation(node) || isCreate(node) || isDestroy(node);

/** The property that holds the word in front of `node`, where it has one. */
function wordOf(node: AstNode): string | undefined {
  if (isProperty(node)) return "access";
  if (isAdapterParam(node)) return "secret";
  if (!isMarkedAction(node)) return undefined;
  return node.private ? "private" : node.internal ? "internal" : undefined;
}

export function checkFieldAccessLines(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const property = wordOf(node);
    if (!property) continue;
    const word = GrammarUtils.findNodeForProperty(node.$cstNode, property);
    // A create or a destroy may have no name; its keyword always stands there.
    const keyword = isCreate(node) ? "create" : isDestroy(node) ? "destroy" : undefined;
    const name = keyword
      ? GrammarUtils.findNodeForKeyword(node.$cstNode, keyword)
      : GrammarUtils.findNodeForProperty(node.$cstNode, "name");
    if (!word || !name || word.range.end.line === name.range.start.line) continue;
    const marked = keyword ?? (isOperation(node) ? `operation ${name.text}(…)` : `${name.text}: …`);
    accept("error", diagMessage("loom.field-access-line", { word: word.text, marked }), {
      node,
      property,
      code: "loom.field-access-line",
    });
  }
}
