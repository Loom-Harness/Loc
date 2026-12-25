// The page macros of a model a test renders on several targets.
//
// A ui on the reference pair builds its pages with `pages(of: [Api]), home`; a
// ui a frozen target renders still says `scaffold(…)`.  A template that takes
// its target per case says `scaffold(…)`, and `livePages` writes the line the
// quick fix of `loom.removed-scaffold` would where the target asks for it.

import { AstUtils } from "langium";
import { apiCoveredSubdomainName } from "../../src/language/api-subdomain.js";
import { headerCalls } from "../../src/language/decl-header.js";
import { isApi, isMacroArgRefList, isUi } from "../../src/language/generated/ast.js";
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

/** The other way: a model written for the reference pair, put on a frozen pack.
 *  Its `pages(of: [Api]), home` becomes the `scaffold(…)` over the subdomains
 *  those apis cover, on every ui that calls no api there. */
export function frozenPages(source: string): string {
  if (!source.includes("pages(of")) return source;
  let text = source;
  const nodes = AstUtils.streamAllContents(parseRaw(source)).toArray();
  const covered = new Map(nodes.filter(isApi).map((a) => [a.name, apiCoveredSubdomainName(a)]));
  for (const ui of nodes.filter(isUi).reverse()) {
    const call = headerCalls(ui.header).find((c) => c.name === "pages");
    const of = call?.args[0]?.value;
    if (!call?.$cstNode || !of || !isMacroArgRefList(of) || uiReadsThroughApis(ui)) continue;
    const { offset, end } = call.$cstNode;
    const subdomains = of.refs.map((a) => covered.get(a));
    const scaffold = `scaffold(subdomains: [${subdomains.join(", ")}], api: [${of.refs.join(", ")}])`;
    text = text.slice(0, offset) + scaffold + text.slice(end).replace(/^,\s*home\b/, "");
  }
  return text;
}
