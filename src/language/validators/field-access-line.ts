// The access word of a field stands on the field's own line.
//
//   note: string internal
//   total: int
//
// Line breaks carry no meaning, so this reads `internal total: int`: the word an
// author put behind `note` hides `total` and leaves `note` served, without a
// word.  Written that way it is an error, which names the field it landed on.

import { GrammarUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isAdapterParam, isProperty, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkFieldAccessLines(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const property = isProperty(node) ? "access" : isAdapterParam(node) ? "secret" : undefined;
    if (!property) continue;
    const word = GrammarUtils.findNodeForProperty(node.$cstNode, property);
    const name = GrammarUtils.findNodeForProperty(node.$cstNode, "name");
    if (!word || !name || word.range.end.line === name.range.start.line) continue;
    const marked = `${name.text}: …`;
    accept("error", diagMessage("loom.field-access-line", { word: word.text, marked }), {
      node,
      property,
      code: "loom.field-access-line",
    });
  }
}
