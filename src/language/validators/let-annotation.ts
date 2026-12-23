// `let x: T = e` — the value must fit the declared type. A bare numeric literal
// promotes to it (`let z: long = 1`, `let fee: money = 5`), as it does for an
// assignment or a property default.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isLetStmt, type Model } from "../generated/ast.js";
import { envForNode, isAssignable, resolveTypeRef, typeToString } from "../type-system.js";
import { canPromoteLiteralTo } from "./_shared.js";
import { misfit } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

export function checkLetAnnotations(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    // A `let` bound to a `send` carries no expression to compare with its
    // declared type; the IR checks it against the handler's result.
    if (!isLetStmt(node) || !node.type || !node.expr) continue;
    const declared = resolveTypeRef(node.type);
    // An unresolved declared type is reported where it is written.
    if (declared.kind === "unknown") continue;
    const bad = misfit(
      node.expr,
      envForNode(node.expr),
      (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared),
    );
    if (bad) {
      accept(
        "error",
        diagMessage("loom.let-type-mismatch", {
          name: node.name,
          actual: typeToString(bad.type),
          declared: typeToString(declared),
          branch: bad.branch,
        }),
        { node, property: "expr", code: "loom.let-type-mismatch" },
      );
    }
  }
}
