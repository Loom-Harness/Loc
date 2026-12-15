// Spellings and forms the language dropped.  The old form still parses (a
// `legacy…` property on its rule) so the error lands on the keyword the author
// wrote; the replacement is named in the catalog text
// (`../../diagnostics/messages/removed.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isResource, type Model, type Resource } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The dropped knobs of a `resource`, as (AST property, keyword the author wrote). */
const REMOVED_KNOBS = [
  ["legacyEvery", "every"],
  ["legacyRetain", "retain"],
  ["legacyTtl", "ttl"],
] as const;

function checkRemovedResource(node: Resource, accept: ValidationAcceptor): void {
  if (node.legacyKind) {
    accept("error", diagMessage("loom.removed-resource-kind", { kind: node.legacyKind }), {
      node,
      property: "legacyKind",
      code: "loom.removed-resource-kind",
    });
  }
  for (const [property, knob] of REMOVED_KNOBS) {
    if (node[property] != null) {
      accept("error", diagMessage("loom.removed-resource-knob", { knob }), {
        node,
        property,
        code: "loom.removed-resource-knob",
      });
    }
  }
}

export function checkRemovedForms(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isResource(node)) checkRemovedResource(node, accept);
  }
}
