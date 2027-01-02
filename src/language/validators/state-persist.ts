// Where a `state` block may be kept (`persist: …`): a page's in its address.
// Nothing else has one, and a `store` says it for all of its fields at once.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isStateBlock, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkStatePersist(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isStateBlock(node) || node.persist === undefined) continue;
    const host = node.$container.$type;
    if (host !== "Page")
      accept(
        "error",
        diagMessage("loom.state-persist-invalid#host", { host: host.toLowerCase() }),
        { node, property: "persist", code: "loom.state-persist-invalid" },
      );
    else if (node.persist !== "url")
      accept("error", diagMessage("loom.state-persist-invalid#value", { value: node.persist }), {
        node,
        property: "persist",
        code: "loom.state-persist-invalid",
      });
  }
}
