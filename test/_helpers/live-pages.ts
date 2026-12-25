// The page macros of a model a test renders on several targets.
//
// A ui on the reference pair builds its pages with `pages(of: [Api]), home`; a
// ui a frozen target renders still says `scaffold(…)`.  A template that takes
// its target per case says `scaffold(…)`, and `livePages` writes the line the
// quick fix of `loom.removed-scaffold` would where the target asks for it.

import { AstUtils } from "langium";
import { isUi } from "../../src/language/generated/ast.js";
import {
  pagesReplacement,
  replacedPageCalls,
  replacePageCalls,
} from "../../src/language/scaffold-api.js";
import { uiReadsThroughApis } from "../../src/language/ui-hosts.js";
import { parseRaw } from "./parse.js";

export function livePages(source: string): string {
  let text = source;
  const uis = AstUtils.streamAllContents(parseRaw(source)).filter(isUi).toArray();
  for (const ui of uis.reverse()) {
    const cst = ui.$cstNode;
    if (!cst || replacedPageCalls(ui).length === 0 || !uiReadsThroughApis(ui)) continue;
    const { items } = pagesReplacement(ui);
    const next = replacePageCalls(ui, text.slice(cst.offset, cst.end), cst.offset, items);
    if (next !== undefined) text = text.slice(0, cst.offset) + next + text.slice(cst.end);
  }
  return text;
}
