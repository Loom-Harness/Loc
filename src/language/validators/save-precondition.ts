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
import { envForNode, typeToString } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
import { type Misfit, notBool } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

export function checkSavePreconditions(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isSavePrecondition(node)) continue;
    const host = node.$container;
    let bad: Misfit | undefined;
    if (isAggregate(host)) bad = notBool(node.expr, envForNode(node.expr));
    else if (isBoundedContext(host)) {
      const typing = typingFor(node);
      for (const agg of host.members.filter((m): m is Aggregate => isAggregate(m))) {
        const whole = typing.synthAtFor(node.expr, agg);
        if (!whole) continue;
        bad = notBool(node.expr, (e) => typing.synthAtFor(e, agg) ?? whole);
        if (bad) break;
      }
    }
    if (!bad) continue;
    const { type, branch } = bad;
    accept(
      "error",
      diagMessage("loom.precondition-not-bool", { actual: typeToString(type), branch }),
      {
        node,
        property: "expr",
        code: "loom.precondition-not-bool",
      },
    );
  }
}
