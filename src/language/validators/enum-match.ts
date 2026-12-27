// `match` over an enum value: every arm names one of its values, once, and the
// arms cover them all or an `else` does.  A miss is an error in a value, a
// statement and page markup alike: the values are a closed list, so the
// compiler can always say which one is forgotten.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { matchCoverage } from "../../util/match-coverage.js";
import {
  enumArmName,
  enumValueNamed,
  type MatchedEnum,
  matchedEnum,
  matchStmtHasElse,
} from "../enum-match.js";
import {
  isMatchExpr,
  isMatchStmt,
  type MatchExpr,
  type MatchStmt,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The case of an absent subject.  No enum value can be spelled so. */
const NULL = "null";

export function checkEnumMatches(model: Model, accept: ValidationAcceptor): void {
  for (const m of modelContents(model)) {
    if (!(isMatchExpr(m) || isMatchStmt(m)) || !m.subject) continue;
    const over = matchedEnum(m);
    if (over) checkArms(m, over, accept);
    else checkNoEnumArms(m, accept);
  }
}

function checkArms(m: MatchExpr | MatchStmt, over: MatchedEnum, accept: ValidationAcceptor): void {
  const values = over.decl?.values.map((v) => v.name);
  if (!values) return;
  const cases = over.optional ? [...values, NULL] : values;
  const named = m.varArms.map((arm) =>
    arm.absent ? NULL : enumValueNamed(enumArmName(arm) ?? "", over.name),
  );
  const { arms, missing } = matchCoverage(cases, named);
  for (const [i, arm] of m.varArms.entries()) {
    if (arm.binding !== undefined) {
      accept(
        "error",
        diagMessage("loom.match-unknown-variant#enum-binding", {
          value: named[i],
          binding: arm.binding,
        }),
        { node: arm, property: "binding", code: "loom.match-unknown-variant" },
      );
    }
    if (arms[i] === "duplicate") {
      accept("error", diagMessage("loom.match-duplicate-variant#enum", { value: named[i] }), {
        node: arm,
        code: "loom.match-duplicate-variant",
      });
    } else if (arms[i] === "unknown") {
      accept(
        "error",
        arm.absent
          ? diagMessage("loom.match-unknown-variant#enum-null", { enumName: over.name })
          : diagMessage("loom.match-unknown-variant#enum", {
              value: enumArmName(arm) ?? arm.varType?.$cstNode?.text,
              enumName: over.name,
              values: values.join(", "),
            }),
        { node: arm, code: "loom.match-unknown-variant" },
      );
    }
  }
  const hasElse = isMatchStmt(m) ? matchStmtHasElse(m) : m.elseExpr !== undefined;
  if (hasElse || missing.length === 0 || m.varArms.length === 0) return;
  const missingTags = missing.map((v) => `'${v}'`).join(", ");
  accept(
    "error",
    isMatchStmt(m)
      ? diagMessage("loom.match-non-exhaustive#statement", { missingTags })
      : diagMessage("loom.match-non-exhaustive", { missingTags }),
    { node: m, property: "subject", code: "loom.match-non-exhaustive" },
  );
}

/** The arms only an enum subject has: `null`, and a value whose name is a word
 *  of the language and so names no type. */
function checkNoEnumArms(m: MatchExpr | MatchStmt, accept: ValidationAcceptor): void {
  for (const arm of m.varArms) {
    if (arm.varType) continue;
    accept(
      "error",
      arm.absent
        ? diagMessage("loom.match-unknown-variant#null", {})
        : diagMessage("loom.match-unknown-variant#no-type", { value: arm.valueName }),
      { node: arm, code: "loom.match-unknown-variant" },
    );
  }
}
