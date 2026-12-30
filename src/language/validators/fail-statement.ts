// `fail` answers a declared `error`; `return` answers a success.
//
//   if stock < qty { fail OutOfStock { available: stock } }
//   match r { Receipt ok => { return ok }  Declined d => { fail d } }
//
// Both spell one statement (`ReturnStmt`), so the split is a rule on the
// answered value:
//   - a `return` never answers an error, directly, through one leg of a value
//     `match` / ternary, or inside a "value or error" union nobody matched
//     (`loom.return-error`);
//   - a `fail` answers nothing else (`loom.fail-not-error`), only from a body
//     whose declared result names that error (`loom.fail-undeclared`), and it
//     ends its block (`loom.fail-unreachable`).

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type Expression,
  isCapability,
  isCommandHandler,
  isDomainServiceOperation,
  isFunctionDecl,
  isLambda,
  isMatchExpr,
  isParenExpr,
  isQueryHandler,
  isReturnStmt,
  isTernaryExpr,
  isWorkflowCreateDecl,
  type Model,
  type ReturnStmt,
  type TypeRef,
} from "../generated/ast.js";
import { isAnyOperation } from "../operation-decl.js";
import { envForNode, resolveTypeRef, typeOf, typeToString } from "../type-system.js";
import type { Ty } from "../typing/ty.js";
import { modelContents } from "./model-contents.js";
import { describeOwner } from "./stmt-placement.js";
import { isErrorTy } from "./structural.js";

/** The values an answered expression may turn out to be: the legs of a value
 *  `match`, a ternary or parentheses, else the expression itself. */
function answeredLegs(e: Expression): Expression[] {
  if (isParenExpr(e)) return answeredLegs(e.inner);
  if (isTernaryExpr(e)) return [e.thenExpr, e.elseExpr].flatMap(answeredLegs);
  if (isMatchExpr(e)) {
    return [
      ...[...e.arms, ...e.varArms].map((a) => a.value),
      ...(e.elseExpr ? [e.elseExpr] : []),
    ].flatMap(answeredLegs);
  }
  return [e];
}

function errorVariants(t: Ty): Ty[] {
  if (t.kind === "union") return t.variants.filter(isErrorTy);
  return isErrorTy(t) ? [t] : [];
}

function checkReturnsNoError(s: ReturnStmt, accept: ValidationAcceptor): void {
  const legs = answeredLegs(s.value);
  for (const leg of legs) {
    const t = typeOf(leg, envForNode(leg));
    const errors = errorVariants(t);
    if (errors.length === 0) continue;
    const error = errors.map((e) => typeToString(e)).join(", ");
    if (t.kind === "union") {
      accept(
        "error",
        diagMessage("loom.return-error#unmatched", { type: typeToString(t), error }),
        { node: leg, code: "loom.return-error" },
      );
    } else if (legs.length > 1) {
      accept("error", diagMessage("loom.return-error#leg", { error }), {
        node: leg,
        code: "loom.return-error",
      });
    } else {
      accept("error", diagMessage("loom.return-error", { error }), {
        node: s,
        code: "loom.return-error",
      });
    }
  }
}

/** The declared result of the body `s` answers for; `callable` is false where
 *  the body has no caller to answer (a reaction, a `create` action, …). */
function answeredResult(s: ReturnStmt): { callable: boolean; returnType?: TypeRef } {
  for (let c: AstNode | undefined = s.$container; c; c = c.$container) {
    if (isLambda(c)) break;
    if (isWorkflowCreateDecl(c) && c.correlation) break;
    if (
      isAnyOperation(c) ||
      isDomainServiceOperation(c) ||
      isCommandHandler(c) ||
      isQueryHandler(c) ||
      isFunctionDecl(c) ||
      isWorkflowCreateDecl(c)
    ) {
      return { callable: true, ...(c.returnType ? { returnType: c.returnType } : {}) };
    }
  }
  return { callable: false };
}

function checkFail(s: ReturnStmt, accept: ValidationAcceptor): void {
  const t = typeOf(s.value, envForNode(s.value));
  if (t.kind === "unknown") return;
  if (!isErrorTy(t)) {
    accept(
      "error",
      errorVariants(t).length > 0
        ? diagMessage("loom.fail-not-error#unmatched", { actual: typeToString(t) })
        : diagMessage("loom.fail-not-error", { actual: typeToString(t) }),
      { node: s, property: "value", code: "loom.fail-not-error" },
    );
    return;
  }
  const error = typeToString(t);
  const owner = describeOwner(s);
  const { callable, returnType } = answeredResult(s);
  if (!callable) {
    accept("error", diagMessage("loom.fail-undeclared#no-caller", { owner, error }), {
      node: s,
      code: "loom.fail-undeclared",
    });
    return;
  }
  const declared = returnType ? resolveTypeRef(returnType) : undefined;
  if (declared?.kind === "unknown") return;
  if (!declared || !errorVariants(declared).some((v) => typeToString(v) === error)) {
    accept("error", diagMessage("loom.fail-undeclared", { owner, error }), {
      node: s,
      code: "loom.fail-undeclared",
    });
  }
}

/** A `fail` ends the body, so the statement after it in its block never runs. */
function checkFailEndsBlock(s: ReturnStmt, accept: ValidationAcceptor): void {
  const block = s.$container;
  const prop = s.$containerProperty;
  const siblings: unknown = prop && prop in block ? block[prop as keyof typeof block] : undefined;
  const next = Array.isArray(siblings) ? siblings[(s.$containerIndex ?? 0) + 1] : undefined;
  if (!next) return;
  accept("error", diagMessage("loom.fail-unreachable", {}), {
    node: next as AstNode,
    code: "loom.fail-unreachable",
  });
}

export function checkFailStatements(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isReturnStmt(node)) continue;
    // A capability's bodies are templates, checked once spliced into a host.
    if (AstUtils.getContainerOfType(node, isCapability)) continue;
    if (node.fail) {
      checkFail(node, accept);
      checkFailEndsBlock(node, accept);
    } else checkReturnsNoError(node, accept);
  }
}
