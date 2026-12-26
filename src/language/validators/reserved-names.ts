// The language reserves the names it ships as built-in types and
// declarations (`src/util/builtin-type-names.ts`).  An authored declaration
// with one of them would shadow the built-in, so it is refused with the same
// reserved-name diagnostic the parser raises for a keyword in a name position.
// Macro output is refused as written source is; declarations the toolchain
// builds itself (the spliced parse service) are not.
//
// The same positions refuse the names of built-ins planned after version 1
// (`src/util/planned-builtin-names.ts`) and the language's retired words, under
// `loom.reserved-type-name`.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { MONEY_DECLARATION_NAMES, RESERVED_BUILTIN_NAMES } from "../../util/builtin-type-names.js";
import {
  PLANNED_MACRO_NAMES,
  PLANNED_UI_PRIMITIVES,
  reservedPlannedName,
} from "../../util/planned-builtin-names.js";
import { CONTRACT_VERBS } from "../../util/repository-contract.js";
import {
  isAggregate,
  isBoundedContext,
  isCapability,
  isComponent,
  isCreate,
  isTestBlock,
  type Model,
} from "../generated/ast.js";
import { isAuthorsDeclaration } from "../macro-origin.js";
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

/** The words the language retired, each with what replaces it. */
const RETIRED_WORDS: Readonly<Record<string, string>> = {
  auditable: "`timestamped` and `attributed`",
  audited: "`changeAudited`, `readAudited` and `disclosureAudited`",
  crudish: "`crud`",
};

/** Whether the declaration's own rule already refuses the name: a component
 *  the dispatcher would not reach, a capability a macro shadows, the retired
 *  `auditable` capability. */
function refusedByItsKind(node: AstNode, name: string): boolean {
  if (isComponent(node)) return PLANNED_UI_PRIMITIVES.has(name);
  return isCapability(node) && (PLANNED_MACRO_NAMES.has(name) || name === "auditable");
}

/** Refuse a planned built-in's name or a retired word on any declaration of a
 *  context, a capability or a component. */
function checkLanguageWord(node: AstNode, name: string, accept: ValidationAcceptor): void {
  const replacement = Object.hasOwn(RETIRED_WORDS, name) ? RETIRED_WORDS[name] : undefined;
  if (replacement === undefined && !reservedPlannedName(name)) return;
  if (refusedByItsKind(node, name) || !isAuthorsDeclaration(node)) return;
  accept(
    "error",
    replacement === undefined
      ? diagMessage("loom.reserved-type-name#planned", { name })
      : diagMessage("loom.reserved-type-name#retired", { name, replacement }),
    { node, property: "name" as never, code: "loom.reserved-type-name" },
  );
}

const MONEY_NAMES: ReadonlySet<string> = new Set(MONEY_DECLARATION_NAMES);

export function checkReservedBuiltinNames(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const domain = DECLARATION_TYPES.has(node.$type) || isBoundedContext(node.$container);
    if (!domain && !isCapability(node) && !isComponent(node)) continue;
    const name = (node as { name?: unknown }).name;
    if (typeof name !== "string" || isTestBlock(node)) continue;
    checkLanguageWord(node, name, accept);
    if (!domain || !RESERVED_BUILTIN_NAMES.has(name)) continue;
    if (!isAuthorsDeclaration(node)) continue;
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

/** An aggregate's contract verbs (`get`, `all`, …) are its static reads, so no
 *  `create` (a static member) may take one.  An instance `operation` may: it is
 *  called on a loaded row, never on the aggregate. */
export function checkReservedAggregateVerbs(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isAggregate(node)) continue;
    for (const m of node.members ?? []) {
      if (!isCreate(m) || !m.name || !CONTRACT_VERBS.has(m.name)) continue;
      if (!isAuthorsDeclaration(m)) continue;
      accept(
        "error",
        diagMessage("loom.reserved-aggregate-verb", { name: m.name, aggregate: node.name }),
        { node: m, property: "name", code: "loom.reserved-aggregate-verb" },
      );
    }
  }
}
