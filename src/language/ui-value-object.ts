// A value object or a `payload` record of a context, built where a ui stands
// (`Place { … }`, `CardPayment { … }`).
//
// A ui is in no context, so it names a context's declaration by its bare name,
// or as `Context.Name`, in a builder as in a type.  The validator, lowering and
// the editor read the answer here.

import { type AstNode, AstUtils } from "langium";
import {
  type BuilderCall,
  isAssignOrCallStmt,
  isBoundedContext,
  isBuilderEntry,
  isCallArg,
  isCallSuffix,
  isComponent,
  isLetStmt,
  isListLit,
  isMatchArm,
  isMatchExpr,
  isParenExpr,
  isStateField,
  isTernaryExpr,
  isUi,
  isVariantArm,
  type PayloadDecl,
  type ValueObject,
} from "./generated/ast.js";
import type { DeclIndex } from "./typing/decl-index.js";
import { typingFor } from "./typing/shared.js";
import { isWalkerPrimitive } from "./walker-stdlib.js";

/** True when `node` sits inside a frontend declaration: a `ui` (its areas,
 *  pages, components and stores) or a model-level `component`.
 *
 *  `Money`, `Card`, `Table`, `Field`, … are walker primitives only there.  In an
 *  operation, a `derived`, a workflow or a domain service, `Money { … }` is an
 *  ordinary record construction, and treating it as a primitive would switch off
 *  every construction check on it. */
export function inFrontendDecl(node: AstNode): boolean {
  return (
    AstUtils.getContainerOfType(node, isUi) !== undefined ||
    AstUtils.getContainerOfType(node, isComponent) !== undefined
  );
}

/** The context that declares `decl`, by name; a root-level one has none. */
export function homeContextName(decl: ValueObject | PayloadDecl): string | undefined {
  return AstUtils.getContainerOfType(decl, isBoundedContext)?.name;
}

/** Whether the builder `bc` of a ui stands where only a value can: an argument
 *  of a method call (`ShopApi.pay(by: Card { … })`), what a cell, a `let` or an
 *  assignment holds, or a field of a record that stands there.  An element never
 *  does, so a record that shares a page primitive's name is the record there.
 *  (A bare call, `Stack(Card { … })`, may build an element out of its arguments.) */
function standsAsValue(bc: BuilderCall, index: DeclIndex): boolean {
  let at: AstNode = bc;
  while (
    isParenExpr(at.$container) ||
    isListLit(at.$container) ||
    isTernaryExpr(at.$container) ||
    isMatchArm(at.$container) ||
    isVariantArm(at.$container) ||
    isMatchExpr(at.$container)
  )
    at = at.$container;
  const holder = at.$container;
  if (isCallArg(holder)) return !isCallSuffix(holder.$container);
  if (isAssignOrCallStmt(holder) || isStateField(holder) || isLetStmt(holder)) return true;
  return isBuilderEntry(holder) && contextRecords(holder.$container, index).length > 0;
}

/** Whether `bc` builds the page primitive of its name. */
export function buildsPrimitive(bc: BuilderCall): boolean {
  return isWalkerPrimitive(bc.type) && inFrontendDecl(bc) && contextRecords(bc).length === 0;
}

/** The context records the builder `bc` of a ui may mean: one when its name
 *  decides it, several when they share the bare name.  Empty outside a ui,
 *  where a component of the ui has the name, and where a page primitive of that
 *  name can stand. */
export function contextRecords(
  bc: BuilderCall,
  index: DeclIndex = typingFor(bc).index,
): (ValueObject | PayloadDecl)[] {
  if (!inFrontendDecl(bc)) return [];
  const isRecord = (p: PayloadDecl): boolean => p.kind === "payload" && p.variants.length === 0;
  if (bc.type.includes(".")) {
    const decl =
      index.find("valueobject", bc.type, bc) ??
      [index.find("payload", bc.type, bc)].find((p) => p && isRecord(p));
    return decl ? [decl] : [];
  }
  const ui = AstUtils.getContainerOfType(bc, isUi);
  const component =
    ui?.members.some((m) => isComponent(m) && m.name === bc.type) ||
    index.findAll("component", bc.type).length > 0;
  if (component) return [];
  const payloads = index.findAll("payload", bc.type).filter(isRecord);
  const inContexts = [...index.findAll("valueobject", bc.type), ...payloads].filter(
    (d) => homeContextName(d) !== undefined,
  );
  const found = inContexts.length > 0 ? inContexts : payloads;
  return found.length > 0 && isWalkerPrimitive(bc.type) && !standsAsValue(bc, index) ? [] : found;
}
