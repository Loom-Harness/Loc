import type { ExprIR } from "../../ir/types/loom-ir.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { barrel } from "./layout.js";
import { renderTsExpr, type TsRenderContext } from "./render-expr.js";

/** A reference to the runtime class of a value object or the object of an
 *  enum, from the module that declares the hosted context's own. */
export const domainTypeRef = (type: string): string => ref(tsNamed(barrel("value-objects"), type));

/** A reference to the namespace of a domain service of the hosted context. */
const domainServiceRef = (service: string): string => ref(tsNamed(barrel("services"), service));

/** `renderTsExpr` for a module whose imports are derived from use: every
 *  domain type and domain service the expression names is written as a symbol. */
export function renderModuleExpr(e: ExprIR, ctx: TsRenderContext = { thisName: "this" }): string {
  return renderTsExpr(e, { typeName: domainTypeRef, serviceName: domainServiceRef, ...ctx });
}
