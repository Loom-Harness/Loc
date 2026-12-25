// `language` dictionary lowering — see src/ir/types/language.ts.

import { type AstNode, AstUtils } from "langium";
import type { LanguageTermIR } from "../ir/types/language.js";
import { composedFor } from "./composed-roots.js";
import { type Expression, isLanguageDecl, type LanguageDecl, type Model } from "./generated/ast.js";

function text(e: Expression | undefined): string | undefined {
  if (!e) return undefined;
  if (e.$type === "NameRef") return (e as { name: string }).name;
  if (e.$type === "StringLit") return (e as { value: string }).value;
  return undefined;
}

export function lowerLanguage(d: LanguageDecl): LanguageTermIR[] {
  return d.terms.map((t) => {
    const term: LanguageTermIR = { language: d.name, name: t.name };
    for (const p of t.props) {
      if (p.name === "plural") term.plural = text(p.value);
      else if (p.name === "description") term.description = text(p.value);
    }
    return term;
  });
}

/** The dictionary of the project `node` belongs to: every `language` block of
 *  its import closure, its own document's last so they win a term declared
 *  twice.  Carried under `language`, the shape `inLanguageOf` takes. */
export function projectLanguage(node: AstNode): { language: LanguageTermIR[] } {
  const root = AstUtils.findRootNode(node) as Model;
  return languageOf([...composedFor(root), root]);
}

/** The dictionary the files `roots` declare together. */
export function languageOf(roots: readonly Model[]): { language: LanguageTermIR[] } {
  return {
    language: roots.flatMap((r) => (r.members ?? []).filter(isLanguageDecl).flatMap(lowerLanguage)),
  };
}
