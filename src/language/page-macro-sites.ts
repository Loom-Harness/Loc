// The macros a page body holds, as the source spells them.
//
//   Table { columns(of: Order), rows: rows.items }
//
// Expansion puts what such a call writes in the call's place, so the finished
// tree no longer holds the call.  The editor still works on the written text:
// rename, references, highlighting and unfold read the calls here.

import { type AstNode, AstUtils } from "langium";
import type {
  Aggregate,
  BuilderCall,
  EntityPart,
  Expression,
  PostfixChain,
} from "./generated/ast.js";

export type PageMacroName = "columns" | "fields" | "cards";

/** The elements each page macro may stand in: it writes entries of that element. */
export const PAGE_MACROS: Readonly<Record<PageMacroName, readonly string[]>> = {
  columns: ["Table", "DataGrid"],
  fields: ["Stack"],
  cards: ["Stack"],
};

export const isPageMacroName = (name: string): name is PageMacroName =>
  Object.hasOwn(PAGE_MACROS, name);

/** One page macro the author wrote. */
export interface PageMacroSite {
  readonly macro: PageMacroName;
  readonly call: PostfixChain;
  /** The element whose entries it writes. */
  readonly element: BuilderCall;
  /** What `of:` names, and the expression that names it. */
  readonly declaration: Aggregate | EntityPart;
  readonly of: Expression;
  /** The fields `except:` leaves out, each with the expression that names it. */
  readonly except: readonly { readonly name: string; readonly at: AstNode }[];
  /** The record `from:` reads. */
  readonly from?: Expression;
  /** The entries it writes, one level: a macro among them stays a call. */
  readonly write: () => readonly Expression[];
}

const _sites = new WeakMap<AstNode, PageMacroSite[]>();

export function recordPageMacroSite(site: PageMacroSite): void {
  const root = AstUtils.findRootNode(site.element);
  _sites.set(root, [...(_sites.get(root) ?? []), site]);
}

/** The page macros written in the file of `root`. */
export const pageMacroSites = (root: AstNode): readonly PageMacroSite[] => _sites.get(root) ?? [];

/** Every node of the file as the source spells it: the tree, and the `from:` of each
 *  page macro, which only the call held. */
export function* writtenNodes(root: AstNode): Generator<AstNode> {
  yield* AstUtils.streamAllContents(root);
  for (const { from } of pageMacroSites(root)) if (from) yield* AstUtils.streamAst(from);
}
