// Macro-expansion diagnostic surfacing.  Two sources feed this check:
//
//   1. The expander's side table (unknown macro, bad arg shapes,
//      composition collisions) — recorded during the pre-link IndexedContent
//      pass.
//   2. A fresh, workspace-aware re-resolution of every `ref` / `refList`
//      argument (`collectUnresolvedMacroRefs`).  The expander stays silent
//      about unresolved refs because at expansion time sibling files may not
//      have loaded yet; re-checking here — on every (re)validation, against
//      the settled workspace — makes a cross-file `has pages(of:
//      [...])` clear once its target file is indexed, while a genuinely
//      unknown ref keeps erroring.  Paired with the `isAffected` override in
//      `ddd-module.ts`, which re-validates macro-host docs on workspace change.

import type { AstNode, ValidationAcceptor } from "langium";
import { collectUnresolvedMacroRefs, macroDiagnostics } from "../../macros/expander.js";
import type { DddServices } from "../ddd-module.js";
import type { Model } from "../generated/ast.js";

export function checkMacroExpansion(
  model: Model,
  accept: ValidationAcceptor,
  services?: DddServices,
): void {
  for (const d of macroDiagnostics(model)) {
    accept(d.severity, d.message, { node: d.node as AstNode, property: d.property, code: d.code });
  }
  collectUnresolvedMacroRefs(model, services?.shared, (d) => {
    accept(d.severity, d.message, { node: d.node as AstNode, property: d.property, code: d.code });
  });
}
