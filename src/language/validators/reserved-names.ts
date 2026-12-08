// The language reserves the names it ships as built-in types and
// declarations (`src/util/builtin-type-names.ts`).  An authored declaration
// with one of them would shadow the built-in, so it is refused with the same
// reserved-name diagnostic the parser raises for a keyword in a name position.
// Declarations the toolchain builds itself (the spliced parse service, any
// macro expansion) carry no source text and are not refused.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { MONEY_DECLARATION_NAMES, RESERVED_BUILTIN_NAMES } from "../../util/builtin-type-names.js";
import { isBoundedContext, type Model } from "../generated/ast.js";
import { originOf } from "../macro-origin.js";
import { modelContents } from "./model-contents.js";

/** Declarations that introduce a type or service name wherever they sit. */
const DECLARATION_TYPES: ReadonlySet<string> = new Set([
  "Aggregate",
  "EntityPart",
  "EnumDecl",
  "ValueObject",
  "EventDecl",
  "PayloadDecl",
  "Workflow",
  "Projection",
  "DomainService",
]);

const MONEY_NAMES: ReadonlySet<string> = new Set(MONEY_DECLARATION_NAMES);

/** Was `node` written by the author, rather than built by the toolchain? */
function isAuthored(node: AstNode): boolean {
  return node.$cstNode !== undefined && originOf(node) === undefined;
}

export function checkReservedBuiltinNames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!DECLARATION_TYPES.has(node.$type) && !isBoundedContext(node.$container)) continue;
    const name = (node as { name?: unknown }).name;
    if (typeof name !== "string" || !RESERVED_BUILTIN_NAMES.has(name)) continue;
    if (!isAuthored(node)) continue;
    accept(
      "error",
      MONEY_NAMES.has(name)
        ? diagMessage("loom.parse-error#builtin-money", { found: name })
        : diagMessage("loom.parse-error#reserved-name", {
            found: name,
            expected: "declaration name",
          }),
      { node, property: "name", code: "loom.parse-error" },
    );
  }
}
