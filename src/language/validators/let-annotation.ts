// `let x: T = e` — the value must fit the declared type. A bare numeric literal
// promotes to it (`let z: long = 1`, `let fee: money = 5`), as it does for an
// assignment or a property default.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { isLetStmt, type Model, type SendRhs } from "../generated/ast.js";
import { envForNode, isAssignable, resolveTypeRef, type Ty, typeToString } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
import { canPromoteLiteralTo } from "./_shared.js";
import { type Misfit, misfit } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

/** The answer of a `send` that does not fit.  A result that may be an error is a
 *  union the body has to `match` first (`loom.workflow-send-result-unmatched`). */
function sendMisfit(send: SendRhs, declared: Ty): Pick<Misfit, "type" | "branch"> | undefined {
  const answer = typingFor(send).synthAt(send);
  if (!answer || answer.kind === "unknown" || answer.kind === "union") return undefined;
  return isAssignable(answer, declared) ? undefined : { type: answer };
}

export function checkLetAnnotations(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isLetStmt(node) || !node.type) continue;
    const declared = resolveTypeRef(node.type);
    // An unresolved declared type is reported where it is written.
    if (declared.kind === "unknown") continue;
    const bad = node.send
      ? sendMisfit(node.send, declared)
      : misfit(
          node.expr,
          envForNode(node),
          (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared),
        );
    if (bad) {
      accept(
        "error",
        diagMessage("loom.let-type-mismatch", {
          name: node.name,
          actual: typeToString(bad.type, declared),
          declared: typeToString(declared, bad.type),
          branch: bad.branch,
        }),
        { node, property: node.send ? "send" : "expr", code: "loom.let-type-mismatch" },
      );
    }
  }
}
