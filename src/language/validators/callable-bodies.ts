// The checks every callable body gets, whatever kind of callable it is.
//
// A callable that declares a result type (`operation pay(): Receipt or Declined`,
// a domain-service operation, a `commandHandler` / `queryHandler`) has every
// `return` checked against it, and must return on every path. A body that is
// not an aggregate `operation` (whose statement walk lives in `statements.ts`)
// still gets the expression checks: record-construction field types, call
// arguments, member-call statements and `emit` fields. Without these, a
// handler or a domain-service operation validated clean whatever it held, and
// the mistake surfaced only when a generated backend failed to compile.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type CommandHandler,
  type DomainServiceOperation,
  isAggregate,
  isCommandHandler,
  isDomainServiceOperation,
  isEmitStmt,
  isEntityPart,
  isFunctionDecl,
  isIfLetStmt,
  isIfStmt,
  isLambda,
  isMatchStmt,
  isNotFoundStmt,
  isOperation,
  isQueryHandler,
  isReturnStmt,
  isWorkflowCreateDecl,
  type Model,
  type Operation,
  type QueryHandler,
  type Statement,
  type TypeRef,
} from "../generated/ast.js";
import {
  allowedHandlerReturns,
  armLocalLetReads,
  inMatchArm,
  terminalMatchReturns,
} from "../handler-return.js";
import { envForNode, isAssignable, resolveTypeRef, typeToString } from "../type-system.js";
import type { Ty } from "../typing/ty.js";
import { canPromoteLiteralTo } from "./_shared.js";
import { misfit } from "./branch-values.js";
import { modelContents } from "./model-contents.js";
import {
  checkConstructionArgTypes,
  checkEmit,
  checkExprCallArgs,
  checkWorkflowBodyCallStmts,
} from "./statements.js";
import { declaresExpectedFailure, isSupportedEntryResult } from "./structural.js";

type Callable = Operation | DomainServiceOperation | CommandHandler | QueryHandler;

function callableLabel(c: Callable): string {
  if (isOperation(c)) return `Operation '${c.name}'`;
  if (isDomainServiceOperation(c)) return `Domain-service operation '${c.name}'`;
  if (isCommandHandler(c)) return `commandHandler '${c.name}'`;
  return `queryHandler '${c.name}'`;
}

/** The callable a `return` belongs to: the nearest enclosing callable, or
 *  `undefined` when a lambda or another body kind sits in between. */
function owningCallable(node: AstNode): AstNode | undefined {
  for (let n = node.$container; n; n = n.$container) {
    if (
      isOperation(n) ||
      isDomainServiceOperation(n) ||
      isCommandHandler(n) ||
      isQueryHandler(n) ||
      isFunctionDecl(n) ||
      isWorkflowCreateDecl(n) ||
      isLambda(n)
    )
      return n;
  }
  return undefined;
}

/** Does this statement list yield a value on every path? A `return`; a
 *  `notFound`, which ends the path with the 404; an `if` / `else if` chain
 *  ending in `else` whose every branch does; an `if let` with an `else` whose
 *  both branches do; a `match` statement whose every arm (and `else`, when
 *  written) does. A loop never counts: its body may not run. */
export function definitelyReturns(stmts: readonly Statement[]): boolean {
  return stmts.some((s) => {
    if (isReturnStmt(s) || isNotFoundStmt(s)) return true;
    if (isIfLetStmt(s)) return definitelyReturns(s.thenBody) && definitelyReturns(s.elseBody);
    if (isIfStmt(s)) {
      if (!definitelyReturns(s.thenBody)) return false;
      if (s.elseIf) return definitelyReturns([s.elseIf]);
      return s.elseBody.length > 0 && definitelyReturns(s.elseBody);
    }
    if (isMatchStmt(s)) {
      if (s.varArms.length === 0) return false;
      if (!s.varArms.every((a) => definitelyReturns(a.body))) return false;
      return s.elseBody.length === 0 || definitelyReturns(s.elseBody);
    }
    return false;
  });
}

/** An operation whose declared result includes its own aggregate (or part)
 *  may end without a `return`: it falls through to `this`, the success
 *  variant. */
function fallsThroughToThis(c: Callable, declared: Ty): boolean {
  if (!isOperation(c)) return false;
  const host = c.$container;
  const isHost = (t: Ty) =>
    t.kind === "record" &&
    (t.shape.of === "aggregate" || t.shape.of === "part") &&
    t.shape.ref === host;
  return declared.kind === "union" ? declared.variants.some(isHost) : isHost(declared);
}

function checkReturns(
  c: Callable,
  returnType: TypeRef,
  body: readonly Statement[],
  accept: ValidationAcceptor,
): void {
  const declared = resolveTypeRef(returnType);
  if (declared.kind === "unknown") return;
  // A `paged` handler's body has one supported shape, `let r = Repo.all(…);
  // return r`, and `loom.paged-query-handler-shape` owns it: the run's rows
  // are the page's items, which a plain assignability check cannot say.
  if (declared.kind === "generic" && declared.ctor === "paged") return;
  const label = callableLabel(c);
  for (const n of AstUtils.streamAllContents(c)) {
    // A `fail` is checked against the declared errors (`fail-statement.ts`).
    if (!isReturnStmt(n) || n.fail || owningCallable(n) !== c) continue;
    const bad = misfit(
      n.value,
      envForNode(n.value),
      (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared),
    );
    if (bad) {
      accept(
        "error",
        diagMessage("loom.return-type-mismatch", {
          label,
          actual: typeToString(bad.type),
          declared: typeToString(declared),
          branch: bad.branch,
        }),
        { node: n, property: "value", code: "loom.return-type-mismatch" },
      );
    }
  }
  if (!definitelyReturns(body) && !fallsThroughToThis(c, declared)) {
    accept(
      "error",
      diagMessage("loom.return-missing", { label, declared: typeToString(declared) }),
      { node: c, property: "name", code: "loom.return-missing" },
    );
  }
}

/** A handler answers once, after its body has run, so a `return` is its last
 *  top-level statement or the `return` of a trailing single-row guard
 *  (`handler-return.ts`).  Anywhere else it would not stop the statements
 *  after it.  A `fail` does stop them, so it stands in any block
 *  (`fail-statement.ts`). */
function checkHandlerReturnPlacement(
  h: CommandHandler | QueryHandler,
  accept: ValidationAcceptor,
): void {
  const allowed = allowedHandlerReturns(h.body);
  // An expected-failure result (`T or E`) may also answer from the last
  // statement of every arm of a terminal `match` (`terminalMatchReturns`).
  const declared = h.returnType ? resolveTypeRef(h.returnType) : undefined;
  const armForm =
    declared && declaresExpectedFailure(declared) ? terminalMatchReturns(h.body) : undefined;
  if (armForm) {
    if (declared && declared.kind !== "unknown" && !isSupportedEntryResult(declared, undefined)) {
      accept(
        "error",
        diagMessage("loom.workflow-return-type-unsupported#handler", {
          label: callableLabel(h),
          declared: typeToString(declared),
        }),
        { node: h, property: "returnType", code: "loom.workflow-return-type-unsupported" },
      );
    }
    for (const ret of armForm.returns) {
      allowed.add(ret);
      const arm = armForm.match.varArms.find((a) => a.body.includes(ret));
      for (const name of armLocalLetReads(ret, arm ? arm.body : armForm.match.elseBody)) {
        accept(
          "error",
          diagMessage("loom.handler-return-not-last#arm-local-let", {
            label: callableLabel(h),
            name,
          }),
          { node: ret, property: "value", code: "loom.handler-return-not-last" },
        );
      }
    }
  } else if (
    declared &&
    declaresExpectedFailure(declared) &&
    !isSupportedEntryResult(declared, undefined)
  ) {
    accept(
      "error",
      diagMessage("loom.workflow-return-type-unsupported#handler", {
        label: callableLabel(h),
        declared: typeToString(declared),
      }),
      { node: h, property: "returnType", code: "loom.workflow-return-type-unsupported" },
    );
  }
  // A command handler that answers a value declares its result type, so the
  // route, the wire contract and the command bus all publish what it answers.
  if (isCommandHandler(h) && !h.returnType) {
    for (const n of AstUtils.streamAllContents(h)) {
      if (!isReturnStmt(n) || n.fail || owningCallable(n) !== h) continue;
      accept("error", diagMessage("loom.handler-return-untyped", { label: callableLabel(h) }), {
        node: n,
        code: "loom.handler-return-untyped",
      });
    }
  }
  for (const n of AstUtils.streamAllContents(h)) {
    if (!isReturnStmt(n) || n.fail || owningCallable(n) !== h || allowed.has(n)) continue;
    accept(
      "error",
      inMatchArm(n)
        ? diagMessage("loom.handler-return-not-last#match-arm", { label: callableLabel(h) })
        : diagMessage("loom.handler-return-not-last", { label: callableLabel(h) }),
      { node: n, code: "loom.handler-return-not-last" },
    );
  }
}

/** The expression checks an aggregate operation gets from its statement walk,
 *  for the bodies that walk never visits. */
function checkBodyExpressions(c: Callable, accept: ValidationAcceptor): void {
  const env = envForNode(c);
  checkConstructionArgTypes(c, env, accept);
  checkExprCallArgs(c, env, accept);
  checkWorkflowBodyCallStmts(c, accept);
  for (const n of AstUtils.streamAst(c)) {
    if (isEmitStmt(n)) checkEmit(n, envForNode(n), accept);
  }
}

export function checkCallableBodies(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isOperation(node)) {
      // A capability's operations are templates; they are checked once spliced
      // into each host aggregate.
      const host = node.$container;
      if (!isAggregate(host) && !isEntityPart(host)) continue;
      if (node.returnType) checkReturns(node, node.returnType, node.body, accept);
      continue;
    }
    if (isDomainServiceOperation(node) || isCommandHandler(node) || isQueryHandler(node)) {
      // An `extern` handler has no body here; its implementation is user code.
      if ((isCommandHandler(node) || isQueryHandler(node)) && node.extern) continue;
      checkBodyExpressions(node, accept);
      if (!isDomainServiceOperation(node)) checkHandlerReturnPlacement(node, accept);
      const body = isDomainServiceOperation(node) ? node.stmts : node.body;
      if (node.returnType) checkReturns(node, node.returnType, body, accept);
    }
  }
}
