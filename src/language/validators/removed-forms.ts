// Spellings the language dropped.  The old form still parses (a `legacy…` flag on
// its rule) so the error lands on the keyword the author wrote; the replacement
// is named in the catalog text (`../../diagnostics/messages/removed.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  isColumnStep,
  isPayloadDecl,
  isRepository,
  isRetrieval,
  isValueObject,
  isWorkflow,
  type Model,
} from "../generated/ast.js";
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
    // An aggregate's own repository node is spliced in by the macro layer
    // (`macros/stdlib/aggregate-repositories.ts`) and carries no source text; one
    // an author wrote does.
    if (isRepository(node) && node.$cstNode) {
      accept("error", diagMessage("loom.removed-repository", { name: node.name }), {
        node,
        property: "name",
        code: "loom.removed-repository",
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
    if (isPayloadDecl(node) && node.legacyBar) {
      accept("error", diagMessage("loom.removed-union-bar", {}), {
        node,
        property: "legacyBar",
        code: "loom.removed-union-bar",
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
