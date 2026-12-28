// `loom.integer-literal-imprecise`: an integer literal outside int64, the range
// of `long`.  A literal past 2^53−1 is a `long` (`int-literal.ts`), so it is
// refused in an `int` slot by its type; one past int64 fits no type.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { Model } from "../generated/ast.js";
import { isIntLit } from "../generated/ast.js";
import { intLiteralValue, isPastLong } from "../int-literal.js";
import { modelContents } from "./model-contents.js";

export function checkIntegerLiteralPrecision(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isIntLit(node) || !isPastLong(node)) continue;
    accept(
      "error",
      diagMessage("loom.integer-literal-imprecise", { written: intLiteralValue(node) }),
      { node, property: "value", code: "loom.integer-literal-imprecise" },
    );
  }
}
