// What a rule is made of beyond its own text.
//
// The rule of a `provenanced` write is the assigned expression and every formula
// it reaches by name, followed to the end: a `let` before it, a `function`, a
// `derived` field, a `criterion`, a named `policy`, a domain service's operation.
// Changing any of them changes the value, so the rule's id covers them
// (`provSiteFor`, `src/ir/lower/lower-expr.ts`) and the captured rule lists them.
//
// Nothing without a body can be reached: an aggregate's operation calls no port
// (`loom.port-call-placement`), and an `extern` operation returns no value.  What
// the outside answered arrives as a parameter, and a parameter is an input, like a
// field and a claim.  A builtin of the language contributes nothing: its name is in
// the text that calls it.

import { type AstNode, AstUtils } from "langium";
import type { RuleUse } from "../util/rule-use.js";
import { canonicalForm, sumOnto } from "./canonical-form.js";
import {
  type Expression,
  isCriterion,
  isDerivedProp,
  isDomainServiceOperation,
  isForStmt,
  isFunctionDecl,
  isIfLetStmt,
  isLetStmt,
  isMatchExpr,
  isMatchStmt,
  isMemberSuffix,
  isNameRef,
  isPolicyDecl,
  isVariantArm,
  isVariantStmtArm,
  type Property,
} from "./generated/ast.js";
import { declarationOf, memberDeclaration, qualifiedName } from "./named-declaration.js";
import { isAnyOperation } from "./operation-decl.js";
import { printExpr } from "./print/print-expr.js";
import { printStructural } from "./print/print-structural.js";

/** The formulas `rule` reaches, in the order a reader meets them; each once, so a
 *  function that calls itself, or two that call each other, end the walk.
 *  `canonical` is the whole rule in the form its id is hashed over.  With `sum`, `rule`
 *  is the `v` of `field += v`, and the whole rule is `field + v`. */
export function ruleClosure(
  rule: Expression,
  sum?: { readonly op: "+" | "-"; readonly field: Property },
): { uses: RuleUse[]; canonical: string } {
  const uses: RuleUse[] = [];
  const keys: string[] = [
    sum ? sumOnto(sum.field, sum.op, canonicalForm(rule)) : canonicalForm(rule),
  ];
  const read: AstNode[] = [rule];
  const inside = (n: AstNode): boolean => read.some((r) => contains(r, n));
  const visit = (formula: AstNode): void => {
    for (const n of [formula, ...AstUtils.streamAllContents(formula)]) {
      const found = formulaOf(n);
      // A name bound inside a text already read is part of that text.
      if (!found || inside(found.node)) continue;
      read.push(found.node);
      uses.push({ kind: found.kind, name: found.name, text: textOf(found.node) });
      keys.push(`${found.kind} ${found.name} ${canonicalForm(found.node)}`);
      visit(found.node);
    }
  };
  visit(rule);
  return { uses, canonical: keys.join("\n") };
}

interface Formula {
  kind: RuleUse["kind"];
  name: string;
  /** The node whose text is the formula. */
  node: AstNode;
}

/** The formula the plain name at `n` stands for, if it stands for one. */
function formulaOf(n: AstNode): Formula | undefined {
  if (isNameRef(n)) {
    const decl = declarationOf(n);
    return decl && asFormula(decl, n.name);
  }
  if (isMemberSuffix(n)) {
    const decl = memberDeclaration(n);
    return decl && asFormula(decl, n.member);
  }
  return undefined;
}

function asFormula(decl: AstNode, name: string): Formula | undefined {
  // A binding stands for what it is bound to.
  if (isLetStmt(decl)) return decl.expr && { kind: "let", name, node: decl.expr };
  // No operation may hold a loop or an `if let`; a body that may is covered here.
  if (isForStmt(decl)) return { kind: "binding", name, node: decl.iterable };
  if (isIfLetStmt(decl)) return { kind: "binding", name, node: decl.source };
  if (isVariantArm(decl) || isVariantStmtArm(decl)) {
    const match = decl.$container;
    const subject = isMatchExpr(match) || isMatchStmt(match) ? match.subject : undefined;
    return subject && { kind: "binding", name, node: subject };
  }
  const owned = qualifiedName(decl, name);
  if (isFunctionDecl(decl)) return { kind: "function", name: owned, node: decl };
  if (isDerivedProp(decl)) return { kind: "derived", name: owned, node: decl };
  if (isCriterion(decl)) return { kind: "criterion", name, node: decl };
  if (isPolicyDecl(decl)) return { kind: "policy", name, node: decl };
  if (isAnyOperation(decl)) return { kind: "operation", name: owned, node: decl };
  if (isDomainServiceOperation(decl)) return { kind: "service", name: owned, node: decl };
  return undefined;
}

function contains(outer: AstNode, n: AstNode): boolean {
  for (let c: AstNode | undefined = n; c; c = c.$container) if (c === outer) return true;
  return false;
}

/** The author's text of `node`; a node a macro wrote has none, so it is printed. */
function textOf(node: AstNode): string {
  if (node.$cstNode) return node.$cstNode.text;
  try {
    return printStructural(node);
  } catch {
    return printExpr(node as Expression);
  }
}
