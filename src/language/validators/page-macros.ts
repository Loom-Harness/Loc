// The `from:` of a page macro that is not the record `of:` names
// (`loom.page-macro-argument`).
//
// A macro expands before types are known, and what it writes need not read `from:`, so the
// written argument is judged here, after linking, as if it stood in the element the macro
// fills.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { type Expression, isAggregate, isLambda, type Model } from "../generated/ast.js";
import { type PageMacroSite, pageMacroSites } from "../page-macro-sites.js";
import { printExpr } from "../print/index.js";
import { typeToString } from "../typing/relations.js";
import { typingFor } from "../typing/shared.js";

/** `found` is `named`, or an aggregate that extends it. */
function isA(found: object, named: object): boolean {
  const seen = new Set<object>();
  for (let at: object | undefined = found; at && !seen.has(at); ) {
    if (at === named) return true;
    seen.add(at);
    at = isAggregate(at) ? at.superType?.ref : undefined;
  }
  return false;
}

/** The type of `from` where it is no record of what `of:` names, without one where the
 *  expression names nothing; undefined where it fits, or its type is not known. */
function misfit({ element, of }: PageMacroSite, from: Expression): { type?: string } | undefined {
  if (isLambda(from)) return { type: "lambda" };
  const found = typingFor(element).synthIn(from, element);
  const type = found?.kind === "optional" ? found.inner : found;
  switch (type?.kind) {
    case "primitive":
    case "id":
    case "enum":
    case "array":
    case "valueobject":
      return { type: typeToString(type) };
    case "none":
    case "never":
      return { type: "null" };
    case "unknown":
      return type.cause === "unresolved-member" ? {} : undefined;
    case "record": {
      const { shape } = type;
      if (shape.of !== "aggregate" && shape.of !== "part" && shape.of !== "projection")
        return undefined;
      return !of || isA(shape.ref, of.declaration) ? undefined : { type: shape.ref.name };
    }
    default:
      return undefined;
  }
}

export function checkPageMacroRecords(model: Model, accept: ValidationAcceptor): void {
  for (const site of pageMacroSites(model)) {
    const { from, macro, of } = site;
    // One a macro wrote is not the author's.
    if (!from?.$cstNode || !site.call.$cstNode || !of) continue;
    const wrong = misfit(site, from);
    if (!wrong) continue;
    accept(
      "error",
      diagMessage("loom.page-macro-argument#from-no-record", {
        macro,
        from: printExpr(from),
        type: wrong.type,
        of: of.declaration.name,
      }),
      { node: from, code: "loom.page-macro-argument" },
    );
  }
}
