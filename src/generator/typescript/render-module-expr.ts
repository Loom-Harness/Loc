import type { ExprIR } from "../../ir/types/loom-ir.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { barrel } from "./layout.js";
import { renderTsExpr, type TsRenderContext } from "./render-expr.js";

/** A reference to the runtime class of a value object or the object of an
 *  enum, from the module that declares the hosted context's own. */
export const domainTypeRef = (type: string): string => ref(tsNamed(barrel("value-objects"), type));

/** `renderTsExpr` for a module whose imports are derived from use: every
 *  domain type the expression names is written as a symbol. */
export function renderModuleExpr(e: ExprIR, ctx: TsRenderContext = { thisName: "this" }): string {
  return renderTsExpr(e, { typeName: domainTypeRef, ...ctx });
}
