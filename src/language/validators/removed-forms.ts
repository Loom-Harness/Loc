// Dropped names that still read as ordinary names: a resource kind, a retired
// capability, `crossTenant` where a policy verb goes.  A dropped SPELLING is a
// syntax error and gets its message from the source text
// (`../removed-spellings.ts`).  The replacement is named in the catalog text
// (`../../diagnostics/messages/removed.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { RETIRED_AUDITABLE } from "../../macros/expander.js";
import { isCapability, isPolicyReadRule, isResource, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";
import { REMOVED_RESOURCE_KINDS } from "./value-menus.js";

export function checkRemovedForms(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isResource(node) && node.kind && REMOVED_RESOURCE_KINDS.includes(node.kind)) {
      accept("error", diagMessage("loom.removed-resource-kind", { kind: node.kind }), {
        node,
        property: "kind",
        code: "loom.removed-resource-kind",
      });
    }
    // A declaration or an `ignoring` list naming the retired `auditable`
    // capability; an application is refused by the macro expander.
    if (isCapability(node) && node.name === RETIRED_AUDITABLE && node.$cstNode) {
      accept("error", diagMessage("loom.removed-auditable", {}), {
        node,
        property: "name",
        code: "loom.removed-auditable",
      });
    }
    if ((node as { bypass?: string[] }).bypass?.includes(RETIRED_AUDITABLE)) {
      accept("error", diagMessage("loom.removed-auditable", {}), {
        node,
        property: "bypass" as never,
        code: "loom.removed-auditable",
      });
    }
    // `allow crossTenant on X`: the word sits where a policy verb goes.
    // Cross-tenant reach is a share record or the registry rung, both spelled
    // without it.
    if (isPolicyReadRule(node) && node.effect === "allow" && node.verb === "crossTenant") {
      accept(
        "error",
        diagMessage("loom.removed-cross-tenant#policy", { target: node.target, verb: "" }),
        { node, property: "verb", code: "loom.removed-cross-tenant" },
      );
    }
  }
}
