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
  Projection,
  Workflow,
} from "./generated/ast.js";

export type PageMacroName = "columns" | "fields" | "cards" | "actions" | "stats" | "menu";

/** The elements each page macro may stand in: it writes entries of that element. */
export const PAGE_MACROS: Readonly<Record<PageMacroName, readonly string[]>> = {
  columns: ["Table", "DataGrid"],
  fields: ["Stack"],
  cards: ["Stack"],
  actions: ["Stack"],
  stats: ["Group"],
  menu: ["Nav"],
};

export const isPageMacroName = (name: string): name is PageMacroName =>
  Object.hasOwn(PAGE_MACROS, name);

/** One page macro the author wrote. */
export interface PageMacroSite {
  readonly macro: PageMacroName;
  readonly call: PostfixChain;
  /** The element whose entries it writes. */
  readonly element: BuilderCall;
  /** What `of:` names, and the expression that names it; `menu` reads the ui around it.
   *  The declaration may stand in another file, so it is read through `current`. */
  readonly of?: {
    readonly declaration: Aggregate | EntityPart | Workflow | Projection;
    readonly at: Expression;
  };
  /** What `except:` leaves out (for `menu` the dotted path of a page), each with the
   *  expression that names it. */
  readonly except: readonly { readonly name: string; readonly at: AstNode }[];
  /** The record it reads. */
  readonly from?: Expression;
  /** The other expressions the call holds: the record `from:` reads, the `id:` and the
   *  apis of `via:`. */
  readonly reads: readonly Expression[];
  /** The entries it writes, one level: a macro among them stays a call. */
  readonly write: () => readonly Expression[];
}

/** `node` as the last parse of its file has it.  An edit in a body parses a file again and
 *  leaves the macros that read its declarations as they are, so a node they kept is of the
 *  former tree: the same declaration is the one of the same kind and name in the same place. */
export function current<T extends AstNode>(node: T): T {
  const root = AstUtils.findRootNode(node);
  const now = root.$document?.parseResult.value;
  if (!now || now === root) return node;
  const path: AstNode[] = [];
  for (let n: AstNode | undefined = node; n && n !== root; n = n.$container) path.unshift(n);
  let at: AstNode | undefined = now;
  for (const step of path) {
    const name = (step as { name?: unknown }).name;
    at = AstUtils.streamContents(at).find(
      (c) =>
        c.$type === step.$type &&
        (name === undefined
          ? c.$containerProperty === step.$containerProperty &&
            c.$containerIndex === step.$containerIndex
          : (c as { name?: unknown }).name === name),
    );
    if (!at) return node;
  }
  return at as T;
}

const _sites = new WeakMap<AstNode, PageMacroSite[]>();

export function recordPageMacroSite(site: PageMacroSite): void {
  const root = AstUtils.findRootNode(site.element);
  const { of } = site;
  const kept: PageMacroSite = of
    ? {
        ...site,
        of: {
          at: of.at,
          get declaration() {
            return current(of.declaration);
          },
        },
      }
    : site;
  _sites.set(root, [...(_sites.get(root) ?? []), kept]);
}

/** The page macros written in the file of `root`. */
export const pageMacroSites = (root: AstNode): readonly PageMacroSite[] => _sites.get(root) ?? [];

/** Every node of the file as the source spells it: the tree, and what each page macro
 *  reads, which only the call held. */
export function* writtenNodes(root: AstNode): Generator<AstNode> {
  yield* AstUtils.streamAllContents(root);
  for (const { reads } of pageMacroSites(root))
    for (const read of reads) yield* AstUtils.streamAst(read);
}
