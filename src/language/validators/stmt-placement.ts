// Placement rules for the statements whose LOWERING is positional.
//
// Three `Statement` alternatives are not lowerable everywhere the grammar
// admits them; each would otherwise produce a SILENT decline:
//
//   - `match s { V b => … }` used for its EFFECTS (`MatchStmt`) lowers to a
//     `variant-match` statement that the frontend walkers render in an action,
//     and that the backend statement spines (`_stmt/target.ts`,
//     `_workflow/stmt-target.ts`) render in an operation / `create` /
//     `destroy` / domain-service / workflow / handler body.  A PURE body — an
//     event-sourced `apply` fold, a projection `on` fold, a `function` — has
//     no statement form of it: a fold is a straight-line state transition and
//     a function computes a value, so there the value form (`let x = match r
//     { … }`) is the one that fits.
//   - `if let v = src { … }` (`IfLetStmt`) is lowered only by
//     `lowerWorkflowStatement` (`src/ir/lower/lower-workflow.ts`).
//   - `for v in xs { … }` (`ForStmt`) is lowered there over the rows of a read,
//     and by the domain lowerer (`lower-stmt.ts`) in an aggregate operation or
//     its `apply`, over a list the body holds.  No other body takes one.
//
// Phase ④, not phase ⑦, because this is where the construct is still VISIBLE.
// The AST knows the construct and its exact span, and containment alone decides
// the answer, so the check needs nothing the IR would add.
//
// The rulings (D-FOR-IN-DOMAIN, amended by D-FAILURE-MODEL):
//
//   - `match` (statement) in a pure fold or a `function` — refused by design.
//     Its subject must also be a simple name in a backend body
//     (`loom.match-subject-not-simple`, the expression form's rule): every arm
//     reads it, so a call there would run once per probe.
//   - `if let` outside a workflow — permanent.  It binds the optional result
//     of a repository read; a domain body reaches its own state through
//     `this`, and cross-aggregate reads from inside an aggregate are already
//     refused (`loom.infra-call-from-aggregate`).
//   - `for` in an aggregate operation or `apply` walks a list the body holds; a
//     loop over the rows of a read stays in a workflow or handler, which saves
//     each row.  A projection fold, a workflow's `apply`, a `function`, a
//     lifecycle body and a domain service take none.
//
// The zone is decided by CONTAINMENT and nothing else, which is why this is a
// single `streamAllContents` pass rather than a hook per body owner.
//
// `with currentTenant = <tenant> { … }` rides it too: a workflow or
// handler body takes any body, and an aggregate `operation` takes the block
// around its emits only (`loom.with-operation#body`) — a domain method reads
// no repository and saves nothing, so raising events in another tenant is the
// one thing the block does there.
//
// `notFound` rides the same pass with two rules of its own:
//
//   - `loom.not-found-placement` — workflow / handler bodies only.  It answers
//     the request with the not-found ProblemDetails, and only those bodies are
//     a request's handler: an aggregate operation is called BY one (its
//     refusals are `precondition` / `requires` / a declared `error` variant),
//     and a page action is the client.
//   - `loom.not-found-unreachable` — last in its block.  It ends the body, so a
//     statement after it can never run; Java rejects the emitted throw-then-
//     statement outright, and on the other four backends it is dead code.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { REMOVED_ORG_CONTEXT_PROVIDER } from "../../util/principal.js";
import { projectSystemMembers } from "../composed-roots.js";
import { matchedEnum } from "../enum-match.js";
import {
  type Expression,
  type ForStmt,
  isActionDecl,
  isAggregate,
  isApply,
  isAwaitExpr,
  isCallSuffix,
  isCommandHandler,
  isComponent,
  isCreate,
  isDestroy,
  isDomainServiceOperation,
  isEmitStmt,
  isForStmt,
  isFunctionDecl,
  isIfLetStmt,
  isMatchStmt,
  isMemberSuffix,
  isNameRef,
  isNotFoundStmt,
  isOnDecl,
  isPage,
  isPostfixChain,
  isProjectionOn,
  isQueryHandler,
  isSendRhs,
  isServicePrincipal,
  isStepStmt,
  isStore,
  isUi,
  isWithStmt,
  isWorkflowCreateDecl,
  type Model,
} from "../generated/ast.js";
import { isAnyOperation } from "../operation-decl.js";
import { typeToString } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
import { modelContents } from "./model-contents.js";

/** Which lowerer owns the body a statement sits in.
 *
 *  `frontend` — a page / component / store action body (or a lambda block
 *  inside one): lowered by `lowerUiAction` and rendered by the six walker
 *  targets.
 *  `workflow` — a workflow `create` / `on` body, or a top-level
 *  `commandHandler` / `queryHandler`: lowered by `lowerWorkflowStatement`.
 *  `domain` — an aggregate / value-object member, a domain-service operation
 *  or a projection fold: lowered by `lowerStatement`.
 *  `unknown` — no classifying ancestor (only reachable from a detached node);
 *  no rule fires, so a future body owner degrades to silence-as-today rather
 *  than to a false refusal. */
export type Zone = "frontend" | "workflow" | "domain" | "unknown";

/** Walk outwards to the first node that decides the zone.  The nesting
 *  statements (`if` / `for` / `if let` / `match` arms) and `Lambda` are
 *  transparent: they inherit the zone of whatever body they sit in. */
export function zoneOf(node: AstNode): Zone {
  for (let c: AstNode | undefined = node.$container; c; c = c.$container) {
    if (isActionDecl(c) || isPage(c) || isComponent(c) || isStore(c) || isUi(c)) return "frontend";
    if (isWorkflowCreateDecl(c) || isOnDecl(c) || isCommandHandler(c) || isQueryHandler(c)) {
      return "workflow";
    }
    if (
      isAnyOperation(c) ||
      isCreate(c) ||
      isDestroy(c) ||
      isApply(c) ||
      isFunctionDecl(c) ||
      isDomainServiceOperation(c) ||
      isProjectionOn(c)
    ) {
      return "domain";
    }
  }
  return "unknown";
}

/** A lowercase noun phrase naming the body the offending statement sits in,
 *  for the message's second half ("… but this one is in <owner>"). */
export function describeOwner(node: AstNode): string {
  for (let c: AstNode | undefined = node.$container; c; c = c.$container) {
    if (isActionDecl(c)) return `action '${c.name}'`;
    if (isAnyOperation(c)) return `operation '${c.name}'`;
    if (isFunctionDecl(c)) return `function '${c.name}'`;
    if (isDomainServiceOperation(c)) return `domain-service operation '${c.name}'`;
    if (isCreate(c)) return "a 'create' body";
    if (isDestroy(c)) return "a 'destroy' body";
    if (isApply(c)) return "an 'apply' fold";
    if (isProjectionOn(c)) return "a projection 'on' fold";
    if (isCommandHandler(c)) return `commandHandler '${c.name}'`;
    if (isQueryHandler(c)) return `queryHandler '${c.name}'`;
    if (isWorkflowCreateDecl(c) || isOnDecl(c)) return "a workflow body";
    if (isPage(c)) return `page '${c.name}'`;
    if (isComponent(c)) return `component '${c.name}'`;
    if (isStore(c)) return `store '${c.name}'`;
  }
  return "this body";
}

/** True when the nearest body owning `node` is a PURE one — an `apply` fold,
 *  a projection `on` fold, or a `function` — where a statement `match` has no
 *  lowering. */
function inPureBody(node: AstNode): boolean {
  for (let c: AstNode | undefined = node.$container; c; c = c.$container) {
    if (isApply(c) || isProjectionOn(c) || isFunctionDecl(c)) return true;
    if (
      isAnyOperation(c) ||
      isCreate(c) ||
      isDestroy(c) ||
      isDomainServiceOperation(c) ||
      isWorkflowCreateDecl(c) ||
      isOnDecl(c) ||
      isCommandHandler(c) ||
      isQueryHandler(c)
    ) {
      return false;
    }
  }
  return false;
}

/** A backend `match` subject must be a name or a member read: an `await`, a
 *  call (`f(…)`) or a calling member (`x.verb(…)`) is not simple. */
function subjectIsNotSimple(subject: Expression): boolean {
  if (isAwaitExpr(subject)) return true;
  if (!isPostfixChain(subject)) return false;
  return subject.suffixes.some((s) => isCallSuffix(s) || (isMemberSuffix(s) && s.call));
}

/** Where a `notFound` may stand: a workflow / handler body. */
function notFoundAllowedAt(node: AstNode): boolean {
  return zoneOf(node) === "workflow";
}

function checkNotFound(
  node: AstNode & { $containerProperty?: string; $containerIndex?: number },
  accept: ValidationAcceptor,
): void {
  if (!notFoundAllowedAt(node)) {
    accept("error", diagMessage("loom.not-found-placement", { owner: describeOwner(node) }), {
      node,
      code: "loom.not-found-placement",
    });
    return;
  }
  const block = node.$container;
  const prop = node.$containerProperty;
  const siblings: unknown =
    block && prop && prop in block ? block[prop as keyof typeof block] : undefined;
  const index = node.$containerIndex;
  if (!Array.isArray(siblings) || index === undefined || index >= siblings.length - 1) return;
  accept("error", diagMessage("loom.not-found-unreachable", {}), {
    node: siblings[index + 1] as AstNode,
    code: "loom.not-found-unreachable",
  });
}

export function checkStatementPlacement(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isNotFoundStmt(node)) {
      checkNotFound(node, accept);
      continue;
    }
    // The statement `match` — an action, or an operation / create / destroy /
    // domain-service / workflow / handler body; never a pure fold or function.
    if (isMatchStmt(node)) {
      const zone = zoneOf(node);
      if (zone === "unknown") continue;
      if (zone === "frontend") {
        // A page action matches the result of an awaited call.  It has no form
        // of a branch on a value (D-PAGE-BODY-EXPRESSION).
        if (matchedEnum(node))
          accept(
            "error",
            diagMessage("loom.variant-match-placement#enum-action", {
              subject: node.subject.$cstNode?.text,
            }),
            {
              node,
              property: "subject",
              code: "loom.variant-match-placement",
            },
          );
        continue;
      }
      if (inPureBody(node)) {
        accept(
          "error",
          diagMessage("loom.variant-match-placement", { owner: describeOwner(node) }),
          { node, property: "subject", code: "loom.variant-match-placement" },
        );
        continue;
      }
      if (subjectIsNotSimple(node.subject)) {
        accept("error", diagMessage("loom.match-subject-not-simple"), {
          node,
          property: "subject",
          code: "loom.match-subject-not-simple",
        });
      }
      continue;
    }
    // `if let` — workflow / handler bodies only, permanently.
    if (isIfLetStmt(node)) {
      if (zoneOf(node) === "workflow") continue;
      accept("error", diagMessage("loom.if-let-placement", { owner: describeOwner(node) }), {
        node,
        property: "var",
        code: "loom.if-let-placement",
      });
      continue;
    }
    // `step` / `undo` / `final` — a later language version, refused wherever
    // they appear.
    if (isStepStmt(node)) {
      accept("error", diagMessage("loom.workflow-steps-later-version"), {
        node,
        code: "loom.workflow-steps-later-version",
      });
      continue;
    }
    // `send` — a workflow or handler body only, as a statement or bound by a
    // `let`: both hold a `SendRhs`.  Outside one no lowerer has a form for it;
    // a handler sending a command is refused at phase ⑦
    // (`workflow-send-checks.ts`).
    if (isSendRhs(node)) {
      if (zoneOf(node) === "workflow") continue;
      accept(
        "error",
        diagMessage("loom.workflow-send-placement#outside", { owner: describeOwner(node) }),
        { node, code: "loom.workflow-send-placement" },
      );
      continue;
    }
    // `with <provider> = <value> { … }` — the one construct that reconfigures
    // a provider for a scope: `currentTenant = <tenant>`, or
    // `currentUser = cause | <service principal>`.  A workflow or handler body
    // only.
    if (isWithStmt(node)) {
      if (node.provider === "currentUser") {
        const name = isNameRef(node.value) ? node.value.name : undefined;
        if (name === undefined || (name !== WITH_CAUSE && !servicePrincipalNamed(node, name))) {
          accept("error", diagMessage("loom.with-provider#current-user", {}), {
            node,
            property: "value",
            code: "loom.with-provider",
          });
          continue;
        }
      } else if (node.provider === REMOVED_ORG_CONTEXT_PROVIDER) {
        accept("error", diagMessage("loom.removed-organization-context", {}), {
          node,
          property: "provider",
          code: "loom.removed-organization-context",
        });
        continue;
      } else if (node.provider !== "currentTenant") {
        accept("error", diagMessage("loom.with-provider#unknown", { provider: node.provider }), {
          node,
          property: "provider",
          code: "loom.with-provider",
        });
        continue;
      }
      if (zoneOf(node) === "workflow") continue;
      if (node.provider === "currentTenant" && inAggregateOperation(node)) {
        for (const st of node.body) {
          if (isEmitStmt(st)) continue;
          accept("error", diagMessage("loom.with-operation#body", { owner: describeOwner(node) }), {
            node: st,
            code: "loom.with-operation",
          });
        }
        continue;
      }
      accept("error", diagMessage("loom.with-placement", { owner: describeOwner(node) }), {
        node,
        property: "provider",
        code: "loom.with-placement",
      });
      continue;
    }
    if (isForStmt(node)) {
      if (zoneOf(node) === "workflow") continue;
      if (walksHeldList(node)) {
        checkWalkedList(node, accept);
        continue;
      }
      accept("error", diagMessage("loom.for-placement", { owner: describeOwner(node) }), {
        node,
        property: "var",
        code: "loom.for-placement",
      });
    }
  }
}

/** Whether the loop stands in a body that walks a list it holds: an aggregate's
 *  operation, or its fold of an event. */
export function walksHeldList(loop: ForStmt): boolean {
  if (inAggregateOperation(loop)) return true;
  const fold = AstUtils.getContainerOfType(loop, isApply);
  return fold !== undefined && isAggregate(fold.$container);
}

/** Such a loop walks a list value. */
function checkWalkedList(loop: ForStmt, accept: ValidationAcceptor): void {
  const type = typingFor(loop).synthAt(loop.iterable);
  if (!type || type.kind === "array" || type.kind === "unknown") return;
  accept(
    "error",
    diagMessage("loom.for-not-list", {
      list: loop.iterable.$cstNode?.text ?? "",
      type: typeToString(type),
    }),
    { node: loop, property: "iterable", code: "loom.for-not-list" },
  );
}

/** True when the nearest body owning `node` is an aggregate `operation`. */
function inAggregateOperation(node: AstNode): boolean {
  for (let c: AstNode | undefined = node.$container; c; c = c.$container) {
    if (isAnyOperation(c)) return true;
    if (
      isCreate(c) ||
      isDestroy(c) ||
      isApply(c) ||
      isFunctionDecl(c) ||
      isDomainServiceOperation(c) ||
      isProjectionOn(c) ||
      isActionDecl(c)
    ) {
      return false;
    }
  }
  return false;
}

/** `with currentUser = cause { … }` — the user whose request raised the event
 *  the body reacts to. */
const WITH_CAUSE = "cause";

/** Whether the project's system declares service principal `user <name>`. */
function servicePrincipalNamed(node: AstNode, name: string): boolean {
  return projectSystemMembers(node).some((m) => isServicePrincipal(m) && m.name === name);
}
