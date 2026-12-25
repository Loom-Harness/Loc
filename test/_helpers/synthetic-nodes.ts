// The AST types no source can spell: an `interface` of the grammar that no
// parser rule returns.  The macro layer builds these nodes (a spliced
// repository, a capability a macro applied, a scaffolded page's navigation
// facts), so a gate that asks "does a source reach this node" or "can the
// printer write it" leaves them out by derivation, not by a list.

import { GrammarAST } from "langium";
import { DddGrammar } from "../../src/language/generated/grammar.js";

export const SYNTHETIC_NODES: ReadonlySet<string> = (() => {
  const grammar = DddGrammar();
  const parsed = new Set(
    grammar.rules.filter(GrammarAST.isParserRule).map((r) => r.returnType?.ref?.name ?? r.name),
  );
  return new Set(grammar.interfaces.map((i) => i.name).filter((n) => !parsed.has(n)));
})();
