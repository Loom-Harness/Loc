// Two declarations of one kind and name in one scope, or one name given two
// values in one record or call.  Only one of the two takes effect, and which
// one differs per construct, so the second is refused wherever it can be
// written.  Kinds with a rule of their own (types, fields, operations, pages,
// deployables, …) are reported by it and not listed here.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  isComponent,
  isDomainService,
  isEmitStmt,
  isPreconditionStmt,
  isStateBlock,
  isStore,
  isUi,
  isUnique,
  isWorkflow,
  type Model,
} from "../generated/ast.js";
import { ruleOwner } from "../rule-names.js";
import { checkRuleNaming } from "./_shared.js";
import { modelContents } from "./model-contents.js";

/** The declarations that repeat a name, by node type, with their source word and, where
 *  the type is shared, the scopes the rule is for. */
const DECLARED: Readonly<Record<string, { word: string; in?: readonly string[] }>> = {
  Adapter: { word: "adapter" },
  AdapterParam: { word: "setting" },
  PolicyDecl: { word: "policy" },
  Capability: { word: "capability" },
  ChannelSource: { word: "channelSource" },
  TimerSource: { word: "timerSource" },
  Component: { word: "component" },
  Store: { word: "store" },
  StateField: { word: "state field" },
  DerivedProp: { word: "derived", in: ["Page", "Component"] },
  ActionDecl: { word: "action", in: ["Store"] },
  Property: { word: "field", in: ["Capability"] },
  Requirement: { word: "requirement" },
  Solution: { word: "solution" },
  TestCase: { word: "testCase" },
  RequirementProp: { word: "entry", in: ["LanguageTerm"] },
};

/** The entries that name what they set, by node type. */
const GIVEN: ReadonlySet<string> = new Set([
  "EmitField",
  "ObjectFieldInit",
  "BuilderEntry",
  "CallArg",
]);

/** The declaration a node shares its names with: a page's `state` blocks are one. */
function scopeOf(node: AstNode): AstNode | undefined {
  const at = node.$container;
  return isStateBlock(at) ? at.$container : at;
}

/** The source word of a scope whose node type is not it. */
const SCOPE_WORD: Readonly<Record<string, string>> = {
  BoundedContext: "context",
  LanguageTerm: "term",
};

/** How a message names the scope: `ui 'Admin'`, or the file's top level. */
function scopeWord(scope: AstNode): string {
  if (scope.$type === "Model") return "the model";
  const name = (scope as { name?: unknown }).name;
  const word = SCOPE_WORD[scope.$type] ?? scope.$type.toLowerCase();
  return typeof name === "string" ? `${word} '${name}'` : word;
}

function recordWord(at: AstNode): string {
  if (isEmitStmt(at)) return `emit ${at.event.$refText}`;
  const type = (at as { type?: unknown }).type;
  return typeof type === "string" ? `'${type}'` : at.$type === "SendRhs" ? "the send" : "the call";
}

/** An argument given by name twice outside a page is reported where the call is
 *  bound to its parameters. */
function boundElsewhere(node: AstNode): boolean {
  return (
    node.$type === "CallArg" &&
    (node.$container?.$type === "CanExpr" ||
      !AstUtils.getContainerOfType(node, (n) => isUi(n) || isComponent(n) || isStore(n)))
  );
}

export function checkDuplicateSiblings(model: Model, accept: ValidationAcceptor): void {
  const seen = new Map<AstNode, Set<string>>();
  /** Whether `key` was already taken in `scope`; takes it otherwise. */
  const taken = (scope: AstNode, key: string): boolean => {
    const keys = seen.get(scope) ?? new Set<string>();
    seen.set(scope, keys);
    if (keys.has(key)) return true;
    keys.add(key);
    return false;
  };
  for (const node of modelContents(model)) {
    const scope = scopeOf(node);
    if (!scope) continue;
    if (isUnique(node)) {
      const columns = [...node.columns].sort().join(", ");
      if (taken(scope, `unique ${columns}`)) {
        accept("error", diagMessage("loom.duplicate-declaration#unique", { columns }), {
          node,
          code: "loom.duplicate-declaration",
        });
      }
      continue;
    }
    if (isPreconditionStmt(node)) {
      // An operation's preconditions are checked with its body.
      const owner = ruleOwner(node);
      if (isWorkflow(owner) || isDomainService(owner)) checkRuleNaming(node, accept);
      continue;
    }
    const name = (node as { name?: unknown }).name;
    if (typeof name !== "string") continue;
    const declared = DECLARED[node.$type];
    if (declared && (!declared.in || declared.in.includes(scope.$type))) {
      if (taken(scope, `${node.$type} ${name}`)) {
        accept(
          "error",
          diagMessage("loom.duplicate-declaration#sibling", {
            kind: declared.word,
            name,
            scope: scopeWord(scope),
          }),
          { node, property: "name" as never, code: "loom.duplicate-declaration" },
        );
      }
    } else if (GIVEN.has(node.$type) && !boundElsewhere(node) && taken(scope, `= ${name}`)) {
      accept("error", diagMessage("loom.duplicate-argument", { name, record: recordWord(scope) }), {
        node,
        property: "name" as never,
        code: "loom.duplicate-argument",
      });
    }
  }
}
