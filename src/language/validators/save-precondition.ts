// A save-time precondition (`precondition onUpdate|onDelete <expr> [else
// <Error>]`) is a predicate, so its expression types to `bool` — on every
// aggregate it reaches.  An aggregate-level one has one typing; a
// context-level one lands on each aggregate of its context and is typed once
// per host (`typingFor(…).synthAtFor`); one inside a `capability` body is
// typed where the expander splices it.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type Aggregate,
  isAggregate,
  isBoundedContext,
  isSavePrecondition,
  type Model,
} from "../generated/ast.js";
import { envForNode, type Ty, typeOf, typeToString } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
import { modelContents } from "./model-contents.js";

export function checkSavePreconditions(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isSavePrecondition(node)) continue;
    const host = node.$container;
    const types: Ty[] = [];
    if (isAggregate(host)) types.push(typeOf(node.expr, envForNode(node.expr)));
    else if (isBoundedContext(host)) {
      const typing = typingFor(node);
      for (const agg of host.members.filter((m): m is Aggregate => isAggregate(m))) {
        const t = typing.synthAtFor(node.expr, agg);
        if (t) types.push(t);
      }
    }
    const wrong = types.find((t) => t.kind !== "primitive" || t.name !== "bool");
    if (!wrong) continue;
    accept("error", diagMessage("loom.precondition-not-bool", { actual: typeToString(wrong) }), {
      node,
      property: "expr",
      code: "loom.precondition-not-bool",
    });
  }
}
