// `language` dictionary lowering — see src/ir/types/language.ts.

import type { Expression, LanguageDecl } from "../../language/generated/ast.js";
import type { LanguageTermIR } from "../types/language.js";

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
