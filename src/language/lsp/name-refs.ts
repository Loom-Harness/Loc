// ---------------------------------------------------------------------------
// The reference sites the cross-reference index cannot see because the source
// spells them as plain names: macro arguments (`routes(of: Sales)`,
// `scaffold(subdomains: [D1])`).  Rename and find-references read them here,
// so one resolution decides both.
// ---------------------------------------------------------------------------

import { type AstNode, AstUtils, type CstNode, GrammarUtils } from "langium";
import { lookupMacro } from "../../macros/registry.js";
import { projectNodes } from "../composed-roots.js";
import { isMacroArgRef, isMacroArgRefList, isMacroCall } from "../generated/ast.js";

/** One token to rewrite when the target takes a new name. */
export interface NameSite {
  cst: CstNode;
  newText: string;
}

/** Every plain-name site of `root` that names `target`. */
export function collectNameSites(root: AstNode, target: AstNode, newName: string): NameSite[] {
  const name = (target as { name?: unknown }).name;
  if (typeof name !== "string") return [];
  const out: NameSite[] = [];
  const push = (cst: CstNode | undefined, newText = newName): void => {
    if (cst) out.push({ cst, newText });
  };
  const at = (node: AstNode, property: string, index?: number): CstNode | undefined =>
    GrammarUtils.findNodeForProperty(node.$cstNode, property, index);

  for (const node of AstUtils.streamAllContents(root)) {
    if (!node.$cstNode) continue; // macro-written: no source token
    if (isMacroCall(node)) {
      // `with <capability>` names the declaration by its call name.
      if (target.$type === "Capability" && node.name === name) push(at(node, "name"));
      const params = lookupMacro(node.name)?.params ?? {};
      for (const arg of node.args) {
        const param = arg.name ? params[arg.name] : undefined;
        if (!param || (param.kind !== "ref" && param.kind !== "refList")) continue;
        const kinds = [param.of].flat() as string[];
        const types = kinds.map((k) => (isCatalogueKind(k) ? `${k}Decl` : k));
        if (!types.includes(target.$type)) continue;
        if (isMacroArgRef(arg.value) && arg.value.ref === name) push(at(arg.value, "ref"));
        if (isMacroArgRefList(arg.value)) {
          arg.value.refs.forEach((r, i) => {
            if (r === name) push(at(arg.value, "refs", i));
          });
        }
      }
    }
  }
  return out;
}

function isCatalogueKind(kind: string): boolean {
  return kind === "Policy" || kind === "Permission" || kind === "Role";
}

/** The declaration the token at `offset` of `root` names through a plain-name
 *  site, so a rename or a reference search can start from a usage. */
export function declarationAt(root: AstNode, offset: number, text: string): AstNode | undefined {
  const name = text.startsWith('"') ? text.slice(1, -1) : text;
  return projectNodes(root)
    .filter((n) => (n as { name?: unknown }).name === name)
    .toArray()
    .find((candidate) =>
      collectNameSites(root, candidate, "_").some((site) => site.cst.offset === offset),
    );
}
