// A port operation's kind (target-language.md §10): `read` (no outside effect)
// or `effect`.  The grammar takes it as a plain identifier so `read` and
// `effect` stay free as names everywhere else; any other word is refused here.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isPortOperation, type Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

const KINDS: ReadonlySet<string> = new Set(["read", "effect"]);

export function checkPortOperationKinds(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPortOperation(node) || KINDS.has(node.kind)) continue;
    accept("error", diagMessage("loom.port-op-kind", { kind: node.kind, op: node.name }), {
      node,
      property: "kind",
      code: "loom.port-op-kind",
    });
  }
}
