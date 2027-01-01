// `loom.page-macro-argument#from-no-record` — the `from:` of a page macro that is no record.
//
// A macro expands before types are known, and what it writes need not read `from:`, so the
// written argument is judged here, after linking, as if it stood in the element the macro
// fills.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { Model } from "../generated/ast.js";
import { pageMacroSites } from "../page-macro-sites.js";
import { printExpr } from "../print/index.js";
import { typeToString } from "../typing/relations.js";
import { typingFor } from "../typing/shared.js";

export function checkPageMacroRecords(model: Model, accept: ValidationAcceptor): void {
  for (const { macro, call, element, from } of pageMacroSites(model)) {
    // One a macro wrote is not the author's.
    if (!from?.$cstNode || !call.$cstNode) continue;
    const found = typingFor(element).synthIn(from, element);
    const type = found?.kind === "optional" ? found.inner : found;
    switch (type?.kind) {
      case "primitive":
      case "id":
      case "enum":
      case "array":
      case "valueobject":
        accept(
          "error",
          diagMessage("loom.page-macro-argument#from-no-record", {
            macro,
            from: printExpr(from),
            type: typeToString(type),
          }),
          { node: from, code: "loom.page-macro-argument" },
        );
        break;
      default:
    }
  }
}
