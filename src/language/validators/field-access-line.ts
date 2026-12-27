// The access word of a field stands on the field's own line.
//
//   note: string internal
//   total: int
//
// Line breaks carry no meaning, so this reads `internal total: int`: the word an
// author put behind `note` hides `total` and leaves `note` served, without a
// word.  Written that way it is an error, which names what the word landed on.
// `private` in front of an operation keeps the same rule.  A node a macro wrote
// has no text, so nothing is asked of it.

import { type AstNode, GrammarUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isAdapterParam, isOperation, isProperty, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The property that holds the word in front of `node`, where it has one. */
function wordOf(node: AstNode): string | undefined {
  if (isProperty(node)) return "access";
  if (isAdapterParam(node)) return "secret";
  return isOperation(node) && node.private ? "private" : undefined;
}

export function checkFieldAccessLines(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const property = wordOf(node);
    if (!property) continue;
    const word = GrammarUtils.findNodeForProperty(node.$cstNode, property);
    const name = GrammarUtils.findNodeForProperty(node.$cstNode, "name");
    if (!word || !name || word.range.end.line === name.range.start.line) continue;
    const marked = isOperation(node) ? `operation ${name.text}(…)` : `${name.text}: …`;
    accept("error", diagMessage("loom.field-access-line", { word: word.text, marked }), {
      node,
      property,
      code: "loom.field-access-line",
    });
  }
}
