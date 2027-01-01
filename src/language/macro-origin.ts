// ---------------------------------------------------------------------------
// Macro-origin token contract.
//
// This lives at the language/AST layer — not under `src/macros/` — because
// both sides that need it already import from `language/`: the macro
// expander (phase ②, `src/macros/expander.ts`) stamps `OriginToken`s onto
// synthesized AST nodes via `ORIGIN_PROP`, and IR lowering (phase ⑤,
// `src/ir/lower/origin.ts`) reads them back before lowering discards
// `$cstNode` for good. Keeping the token contract here means capturing
// macro provenance at lowering never requires an `ir/` → `macros/` import.
// ---------------------------------------------------------------------------

import type { AstNode } from "langium";
import type { MacroCall, PostfixChain } from "./generated/ast.js";

/** Hidden property on every macro-emitted AST node — the expander sets it
 * when splicing, and the validator/diagnostics layer and IR lowering read
 * it to redirect errors / provenance back at the `with X(...)` call site.
 * Not part of the public Langium AST contract. */
export const ORIGIN_PROP = "$origin" as const;

/** Opaque origin tag attached to every synthesised AST node by the macro
 * factories.  Carries a reference back to the `with X(...)` call site's CST
 * node so diagnostic renderers (and origin capture at lowering) can resolve
 * synthesised members against the user's source position.  Construction is
 * internal to the expander; macro authors never touch the inside. */
export interface OriginToken {
  readonly _kind: "macro-origin";
  readonly macroName: string;
  /** The `has X(…)` item, or the call inside a page body, whose expansion produced any nodes tagged with
   * this token.  May lack CST info if it was itself macro-emitted (future:
   * nested macro calls). */
  readonly callNode: MacroCall | PostfixChain;
}

const WRITTEN_FROM = "$writtenFrom" as const;

/** Say that a macro wrote `node` from the declaration `source` and gave it that name: the
 *  field of a request record from the parameter it carries.  Renaming the one renames the
 *  other, which only the macro knows. */
export function writtenFrom<T extends AstNode>(node: T, source: AstNode): T {
  (node as Record<string, unknown>)[WRITTEN_FROM] = source;
  return node;
}

/** The declaration in the source whose name `node` carries: itself, or what a macro wrote
 *  it from, through every macro in between (a field, the parameter `has crud` writes from
 *  it, the field of the command that carries the parameter). */
export function namedAfter(node: AstNode): AstNode {
  let at = node;
  for (
    let from: unknown = at;
    from;
    from = (at as unknown as Record<string, unknown>)[WRITTEN_FROM]
  )
    at = from as AstNode;
  return at;
}

/** Read the origin token off a node, if any.  Walks the `$container` chain
 * so a property buried inside a synthesised operation body still reports
 * its origin. */
export function originOf(node: unknown): OriginToken | undefined {
  let cur: unknown = node;
  while (cur && typeof cur === "object") {
    const v = (cur as Record<string, unknown>)[ORIGIN_PROP];
    if (v !== undefined) return v as OriginToken;
    cur = (cur as Record<string, unknown>).$container;
  }
  return undefined;
}

/** The `with X(...)` clause a macro-synthesised node is attributed to: the
 *  nearest origin call site that has a CST of its own, and the macro named
 *  there.  A nested invocation's call node may itself be synthesised, so the
 *  walk continues through that call node's own origin until it reaches a
 *  clause the user wrote.  `undefined` when the node carries no origin, or
 *  when no call site in the chain has source text. */
export function macroCallSiteOf(node: unknown): OriginToken | undefined {
  const seen = new Set<OriginToken>();
  let token = originOf(node);
  while (token && !seen.has(token)) {
    if (token.callNode.$cstNode) return token;
    seen.add(token);
    token = originOf(token.callNode);
  }
  return undefined;
}

/** Does the model's author answer for the declaration `node` — written in
 *  source, or emitted by a macro they invoked?  The toolchain's own splices (a
 *  built-in library, a record derived from the model) carry neither source text
 *  nor an origin.  A rule about which names a declaration may take asks this:
 *  macro output is source the author can `unfold`, so it takes the same rules. */
export function isAuthorsDeclaration(node: AstNode): boolean {
  return node.$cstNode !== undefined || originOf(node) !== undefined;
}

/** Does `node` stand in the source as the author wrote it, rather than in a
 *  macro's output?  Only for choosing WHICH of several copies of one mistake to
 *  report; whether a declaration is judged at all is `isAuthorsDeclaration`. */
export function isWrittenInSource(node: AstNode): boolean {
  return node.$cstNode !== undefined;
}
