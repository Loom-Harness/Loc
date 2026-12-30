// ---------------------------------------------------------------------------
// Rule names — the identity of an `invariant` / field `check` / `precondition`.
//
// A rule is named with a colon (`invariant nameRequired: name.length > 0`,
// `title: string check nonEmpty: …`, `precondition inStock: qty <= stock`).
// Its user-facing text is keyed by that name, not by its wording:
//
//   <Ctx>.<Owner>.rule.<name>              (src/util/model-text-key.ts)
//   <Ctx>.<Agg>.<action>.rule.<name>       a `precondition` of an aggregate action
//   <Ctx>.<Workflow>.<start>.rule.<name>   a `precondition` of a named start
//
// The OWNER is the declaration whose rule namespace the name lives in: an
// aggregate (its own invariants, its parts' invariants and every field `check`
// share it), a value object, a command / query handler, or a workflow.  Each
// action of an aggregate (`operation`, `create`, `destroy`) has a namespace of
// its own, so two operations may use one rule name; so has each named `create` of
// a workflow, whose unnamed `create` and `on` bodies share the workflow's.  Names are unique per
// namespace (`loom.rule-name-duplicate`).
//
// Pure language layer: AST only.  The lowering (`src/ir/lower/rule-message.ts`)
// and the validator read the same declared names, so the key a rule lowers to
// and the name the duplicate check sees cannot disagree.
// ---------------------------------------------------------------------------

import { type AstNode, AstUtils } from "langium";
import {
  type Invariant,
  isAggregate,
  isBoundedContext,
  isCommandHandler,
  isCreate,
  isDestroy,
  isDomainService,
  isInvariant,
  isOperation,
  isPartOperation,
  isPreconditionStmt,
  isProperty,
  isQueryHandler,
  isValueObject,
  isWorkflow,
  isWorkflowCreateDecl,
  type PreconditionStmt,
  type Property,
} from "./generated/ast.js";

/** A node that declares a rule: an invariant, a property carrying a `check`,
 *  or a precondition statement. */
export type RuleNode = Invariant | Property | PreconditionStmt;

/** The declaration owning a rule namespace. */
export type RuleOwner = AstNode & { name: string };

const isOwner = (n: AstNode): n is RuleOwner =>
  isAggregate(n) ||
  isValueObject(n) ||
  isCommandHandler(n) ||
  isQueryHandler(n) ||
  isWorkflow(n) ||
  isDomainService(n);

/** True when `n` declares a rule. */
function isRuleNode(n: AstNode): n is RuleNode {
  return isInvariant(n) || isPreconditionStmt(n) || (isProperty(n) && n.check !== undefined);
}

/** The name the rule DECLARES (`name:` / `check name:`), if any. */
export function declaredRuleName(n: RuleNode): string | undefined {
  return isProperty(n) ? n.checkName : n.name;
}

/** The declaration whose rule namespace `n` lives in. */
export function ruleOwner(n: AstNode): RuleOwner | undefined {
  for (let cur = n.$container; cur; cur = cur.$container) if (isOwner(cur)) return cur;
  return undefined;
}

/** The action of its aggregate, or the named start of its workflow, that a
 *  `precondition` is written in, by name.  An aggregate's unnamed `create` /
 *  `destroy` goes by its keyword.  `undefined` for a rule of
 *  the owner itself. */
export function ruleAction(n: AstNode): string | undefined {
  for (let cur: AstNode | undefined = n; cur && !isOwner(cur); cur = cur.$container) {
    // A part's operation may share its name with one of the aggregate.
    if (isPartOperation(cur)) return `${cur.$container.name}.${cur.name}`;
    if (isOperation(cur)) return cur.name;
    if (isCreate(cur)) return cur.name ?? "create";
    if (isDestroy(cur)) return cur.name ?? "destroy";
    if (isWorkflowCreateDecl(cur)) return cur.name;
  }
  return undefined;
}

/** The bounded context `n` is declared in (`undefined` at system level). */
export function ruleContext(n: AstNode): string | undefined {
  return AstUtils.getContainerOfType(n, isBoundedContext)?.name;
}

/** Every rule in the namespace `n` is named in, `n` included, in document
 *  order. */
export function rulesBeside(n: AstNode): RuleNode[] {
  const owner = ruleOwner(n);
  if (!owner) return [];
  const action = ruleAction(n);
  const out: RuleNode[] = [];
  for (const r of AstUtils.streamAllContents(owner)) {
    if (isRuleNode(r) && ruleOwner(r) === owner && ruleAction(r) === action) out.push(r);
  }
  return out;
}

/** The name of rule `n`, or `undefined` for an unnamed rule. */
export function ruleNameOf(n: RuleNode): string | undefined {
  return declaredRuleName(n) ?? undefined;
}
