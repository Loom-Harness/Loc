// A value object of a context, built where a ui stands (`Place { … }`).
//
// A ui is in no context, so it names a context's declaration by its bare name,
// or as `Context.Name`, in a builder as in a type.  The validator, lowering and
// the editor read the answer here.

import { type AstNode, AstUtils } from "langium";
import {
  type BuilderCall,
  isBoundedContext,
  isComponent,
  isUi,
  type ValueObject,
} from "./generated/ast.js";
import { typingFor } from "./typing/shared.js";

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

/** The context that declares `vo`, by name; a root-level one has none. */
export function homeContextName(vo: ValueObject): string | undefined {
  return AstUtils.getContainerOfType(vo, isBoundedContext)?.name;
}

/** The context value objects the builder `bc` of a ui may mean: one when its
 *  name decides it, several when they share the bare name.  Empty outside a ui,
 *  and where a component of the ui has the name. */
export function contextValueObjects(bc: BuilderCall): ValueObject[] {
  if (!inFrontendDecl(bc)) return [];
  const { index } = typingFor(bc);
  if (bc.type.includes(".")) {
    const vo = index.find("valueobject", bc.type, bc);
    return vo ? [vo] : [];
  }
  const ui = AstUtils.getContainerOfType(bc, isUi);
  const component =
    ui?.members.some((m) => isComponent(m) && m.name === bc.type) ||
    index.findAll("component", bc.type).length > 0;
  return component
    ? []
    : index.findAll("valueobject", bc.type).filter((v) => homeContextName(v) !== undefined);
}
