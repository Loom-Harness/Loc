// Spellings the language dropped.  The old form still parses (a `legacy…` flag on
// its rule) so the error lands on the keyword the author wrote; the replacement
// is named in the catalog text (`../../diagnostics/messages/removed.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isColumnStep, isRetrieval, isValueObject, isWorkflow, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkRemovedForms(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isValueObject(node) && node.legacySpelling) {
      accept("error", diagMessage("loom.removed-valueobject", {}), {
        node,
        keyword: "valueobject",
        code: "loom.removed-valueobject",
      });
    }
    if (isWorkflow(node) && node.legacyEventSourced) {
      accept("error", diagMessage("loom.removed-event-sourced", {}), {
        node,
        property: "legacyEventSourced",
        code: "loom.removed-event-sourced",
      });
    }
    if (isColumnStep(node) && node.legacyEquals) {
      accept("error", diagMessage("loom.removed-backfill-equals", {}), {
        node,
        property: "legacyEquals",
        code: "loom.removed-backfill-equals",
      });
    }
    if (isRetrieval(node) && node.legacyColon) {
      accept("error", diagMessage("loom.removed-retrieval-where-colon", {}), {
        node,
        property: "legacyColon",
        code: "loom.removed-retrieval-where-colon",
      });
    }
  }
}
