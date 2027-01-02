// Operation-body statement checks: assign / collection-mutate / call,
// emit, requires / precondition / let.  Plus the `lvalueType` and
// `lvalueIsDerived` helpers that target type-resolution / derived-
// rejection logic on the lhs of an assignment.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { nearestName } from "../../util/edit-distance.js";
import type {
  Aggregate,
  Apply,
  AssignOrCallStmt,
  BuilderCall,
  CallArg,
  Component,
  Create,
  Destroy,
  EntityPart,
  Expression,
  LValue,
  Model,
  ProjectionOn,
  Statement,
} from "../generated/ast.js";
import {
  isApply,
  isAssignOrCallStmt,
  isCallSuffix,
  isDerivedProp,
  isEntityPart,
  isForStmt,
  isFunctionDecl,
  isIfLetStmt,
  isIfStmt,
  isLambda,
  isLetStmt,
  isMatchStmt,
  isMemberSuffix,
  isNameRef,
  isParameter,
  isPartOperation,
  isPostfixChain,
  isPreconditionStmt,
  isProjectionOn,
  isRequiresStmt,
  isTestBlock,
  isThisRef,
  isVariantStmtArm,
} from "../generated/ast.js";
import {
  type AnyOperation,
  declaredOutside,
  isAnyOperation,
  partOperation,
} from "../operation-decl.js";
import { isPartReference } from "../part-reference.js";
import { isPatchStmt } from "../patch-stmt.js";
import {
  type Env,
  envForNode,
  findFunction,
  findOperation,
  freeCallFunction,
  isAssignable,
  lookupRootMember,
  makeEnv,
  paramType,
  stepInto,
  stepIntoNode,
  T,
  type Ty,
  typeOf,
  typeToString,
} from "../type-system.js";
import { declaresDataMember } from "../typing/elaborate.js";
import { typingFor } from "../typing/shared.js";
import { resolveComponent, resolveStoreAction } from "../ui-callees.js";
import { isWalkerPrimitive } from "../walker-stdlib.js";
import {
  canPromoteLiteralTo,
  checkRuleNaming,
  envForAggregate,
  envForPart,
  pathString,
} from "./_shared.js";
import { misfit, notBool } from "./branch-values.js";
import { resolveRecordDecl } from "./builder-call.js";
import { modelContents } from "./model-contents.js";
import { checkPatch, checkRowPatch } from "./patch-calls.js";
import {
  type ArgAdmit,
  admitTestLiteral,
  checkCallArgs,
  checkDeclarationCall,
  checkFiredAction,
  isNumber,
} from "./value-sites.js";

/** An aggregate action whose body reuses operation-body statement
 * rules: today's `operation`, plus the lifecycle `create` / `destroy`
 * keywords.  Body type-checking is identical across the three. */
type ActionLike = AnyOperation | Create | Destroy | Apply;

/** What a body runs on: its bare names and `this` are its members. */
type Host = Aggregate | EntityPart;

/** `agg` holds `op`, itself or through one of its parts. */
export function checkOperation(op: AnyOperation, agg: Aggregate, accept: ValidationAcceptor): void {
  const part = isPartOperation(op) ? op.$container : undefined;
  const host: Host = part ?? agg;
  const rowEnv = part ? envForPart(agg, part) : envForAggregate(agg);
  // `when Expr` (canCommand state gate, criterion.md use site 2): a pure
  // bool predicate over the aggregate's OWN state.  It type-checks in the
  // aggregate env — operation parameters are deliberately out of scope
  // (the NakedObjects-style split: arg-aware checks go through
  // `from <Criterion>(args)` on the parameters, not through `when`).
  if (op.when) {
    const paramNames = new Set(op.params.map((p) => p.name));
    for (const node of AstUtils.streamAst(op.when)) {
      const name = (node as { $type: string; name?: string }).name;
      if (node.$type === "NameRef" && name !== undefined && paramNames.has(name)) {
        accept(
          "error",
          diagMessage("loom.when-references-op-param", { name: op.name, param: name }),
          { node: op, property: "when", code: "loom.when-references-op-param" },
        );
      }
    }
    const bad = notBool(op.when, rowEnv);
    if (bad) {
      accept(
        "error",
        diagMessage("loom.when-not-bool", { actual: typeToString(bad.type), branch: bad.branch }),
        {
          node: op,
          property: "when",
          code: "loom.when-not-bool",
        },
      );
    }
    if (op.private && !part) {
      // The gate itself DOES still run — per D-WHEN-GATE-DOMAIN the
      // `when` predicate is emitted at the domain-method entry on every
      // backend, so an in-system caller (a workflow step, another domain
      // method) is refused.  What a private operation loses is the HTTP
      // surface: no route to gate, and no `can-<op>` companion for a UI to
      // read.  The warning says exactly that, and no more.
      accept("warning", diagMessage("loom.when-private-operation", { name: op.name }), {
        node: op,
        property: "when",
        code: "loom.when-private-operation",
      });
    }
  }

  // Build env with parameters and walk body
  const bindings = new Map<string, { type: Ty; origin: AstNode }>();
  for (const p of op.params) bindings.set(p.name, { type: paramType(p), origin: p });
  let env: Env = makeEnv(rowEnv, bindings, { aggregate: agg, ...(part ? { part } : {}) });

  // `requires Expr` — the authorization gate (authorization.md §11.3): a bool
  // pre-check (403) over `currentUser` + the operation params + the loaded
  // `this` resource.  Unlike `when`, params ARE in scope (an authz decision is
  // routinely arg-aware).  It types to bool exactly like an in-body `requires`
  // statement (which is what it lowers to); a non-bool gate is rejected here.
  op.gates.forEach((gate, index) => {
    const bad = notBool(gate, env);
    if (bad) {
      accept(
        "error",
        diagMessage("loom.requires-not-bool", {
          actual: typeToString(bad.type),
          branch: bad.branch,
        }),
        {
          node: op,
          property: "gates",
          index,
          code: "loom.requires-not-bool",
        },
      );
    }
  });

  for (const stmt of op.body) {
    env = checkStatement(stmt, host, op, env, accept);
  }
}

/** Shared body type-check for the lifecycle `create` / `destroy`
 * keywords — binds params, walks the body through the same statement
 * checks as `operation`.  The kind tag carries the lifecycle
 * asymmetry; the body discipline is identical. */
function checkActionBody(node: Create | Destroy, agg: Aggregate, accept: ValidationAcceptor): void {
  const bindings = new Map<string, { type: Ty; origin: AstNode }>();
  for (const p of node.params) bindings.set(p.name, { type: paramType(p), origin: p });
  let env: Env = makeEnv(envForAggregate(agg), bindings, { aggregate: agg });
  node.gates.forEach((gate, index) => {
    const bad = notBool(gate, env);
    if (bad) {
      accept(
        "error",
        diagMessage("loom.requires-not-bool", {
          actual: typeToString(bad.type),
          branch: bad.branch,
        }),
        {
          node,
          property: "gates",
          index,
          code: "loom.requires-not-bool",
        },
      );
    }
  });
  for (const stmt of node.body) {
    env = checkStatement(stmt, agg, node, env, accept);
  }
}

export function checkCreate(c: Create, agg: Aggregate, accept: ValidationAcceptor): void {
  checkActionBody(c, agg, accept);
  // `this.id` is unassigned inside a create body — the id is allocated
  // at persistence, after the body runs, so reading it has no defined
  // semantics (lifecycle-operations.md, body rule 2).
  for (const node of AstUtils.streamAllContents(c)) {
    if (!isPostfixChain(node) || !isThisRef(node.head)) continue;
    const first = node.suffixes[0];
    if (first && isMemberSuffix(first) && first.member === "id") {
      accept("error", diagMessage("loom.this-id-in-create", { name: agg.name }), {
        node: first,
        property: "member",
        code: "loom.this-id-in-create",
      });
    }
  }
}

/** An `apply` fold of an aggregate: its statements are checked as an operation's are. */
export function checkApply(ap: Apply, agg: Aggregate, accept: ValidationAcceptor): void {
  const first = ap.body[0];
  const event = first && typingFor(first).bindingAt(first, ap.param);
  const bindings = new Map<string, { type: Ty; origin: AstNode }>();
  if (event) bindings.set(ap.param, { type: event.ty, origin: ap });
  let env: Env = makeEnv(envForAggregate(agg), bindings, { aggregate: agg });
  for (const stmt of ap.body) env = checkStatement(stmt, agg, ap, env, accept);
}

/** The assignments of a folded projection's `on`: like an `apply`, it writes fields of
 *  its row and no local. */
export function checkProjectionFold(
  on: ProjectionOn,
  fields: ReadonlySet<string>,
  accept: ValidationAcceptor,
): void {
  for (const node of AstUtils.streamAllContents(on)) {
    if (isAssignOrCallStmt(node) && node.op)
      checkAssignThroughLocal(node, (name) => fields.has(name), envForNode(node), accept);
  }
}

export function checkDestroy(d: Destroy, agg: Aggregate, accept: ValidationAcceptor): void {
  checkActionBody(d, agg, accept);
}

/** The per-statement checks (assignment types, `precondition` / `requires`
 *  bool, `emit`, call statements) of one statement, descending into the
 *  statement lists of an `if` / `else`, `if let`, `for` and statement `match`.
 *  A nested block's `let`s are scoped to that block. */
export function checkStatement(
  stmt: Statement,
  agg: Host,
  op: ActionLike,
  env: Env,
  accept: ValidationAcceptor,
): Env {
  const block = (stmts: readonly Statement[], from: Env = env): void => {
    let inner = from;
    for (const s of stmts) inner = checkStatement(s, agg, op, inner, accept);
  };
  if (isIfStmt(stmt)) {
    block(stmt.thenBody);
    if (stmt.elseIf) checkStatement(stmt.elseIf, agg, op, env, accept);
    block(stmt.elseBody);
    return env;
  }
  if (isIfLetStmt(stmt)) {
    block(stmt.thenBody);
    block(stmt.elseBody);
    return env;
  }
  /** `env` with `name`, as the typing pass bound it at the head of `stmts`. */
  const bound = (name: string | undefined, stmts: readonly Statement[], origin: AstNode): Env => {
    const first = stmts[0];
    const b = name && first ? typingFor(first).bindingAt(first, name) : undefined;
    return b ? makeEnv(env, new Map([[name!, { type: b.ty, origin }]])) : env;
  };
  if (isForStmt(stmt)) {
    block(stmt.body, bound(stmt.var, stmt.body, stmt));
    return env;
  }
  if (isMatchStmt(stmt)) {
    for (const arm of stmt.varArms) block(arm.body, bound(arm.binding, arm.body, arm));
    block(stmt.elseBody);
    return env;
  }
  if (isPreconditionStmt(stmt)) {
    checkRuleNaming(stmt, accept);
    const bad = notBool(stmt.expr, env);
    if (bad) {
      accept(
        "error",
        diagMessage("loom.precondition-not-bool", {
          actual: typeToString(bad.type),
          branch: bad.branch,
        }),
        {
          node: stmt,
          property: "expr",
          code: "loom.precondition-not-bool",
        },
      );
    }
    return env;
  }
  if (isRequiresStmt(stmt)) {
    const bad = notBool(stmt.expr, env);
    if (bad) {
      accept(
        "error",
        diagMessage("loom.requires-not-bool", {
          actual: typeToString(bad.type),
          branch: bad.branch,
        }),
        {
          node: stmt,
          property: "expr",
          code: "loom.requires-not-bool",
        },
      );
    }
    return env;
  }
  if (isLetStmt(stmt)) {
    const t = typeOf(stmt.expr, env);
    const next = new Map<string, { type: Ty; origin: AstNode }>();
    next.set(stmt.name, { type: t, origin: stmt });
    return makeEnv(env, next);
  }
  if (isAssignOrCallStmt(stmt)) {
    checkAssignOrCall(stmt, agg, op, env, accept);
    return env;
  }
  return env;
}

export function checkAssignOrCall(
  stmt: AssignOrCallStmt,
  agg: Host,
  op: ActionLike,
  env: Env,
  accept: ValidationAcceptor,
): void {
  if (!stmt.op) {
    // Bare call statement.  A fold calls nothing (`loom.applier-impure`).
    if (!isApply(op)) checkCallStmt(stmt, agg, op, env, accept);
    return;
  }
  const declares = (name: string): boolean => declaresDataMember(agg, name);
  if (checkAssignThroughLocal(stmt, declares, env, accept)) return;
  if ((stmt.target.tail.at(-1) ?? stmt.target.head) === "id") {
    accept("error", diagMessage("loom.assign-to-id", { path: pathString(stmt.target) }), {
      node: stmt,
      property: "target",
      code: "loom.assign-to-id",
    });
    return;
  }
  const targetType = lvalueType(stmt.target, accept);
  // Reject assignment to a derived property — derived members are
  // computed from other state and writing to them would silently no-op.
  if (lvalueIsDerived(stmt.target, agg)) {
    accept("error", diagMessage("loom.assign-to-derived", { path: pathString(stmt.target) }), {
      node: stmt,
      property: "target",
      code: "loom.assign-to-derived",
    });
    return;
  }
  // The value's type is `checkValueSites`'.
  if (stmt.op !== ":=" && targetType.kind !== "array" && !isNumber(targetType)) {
    const absent = targetType.kind === "optional" && isNumber(targetType.inner);
    const op = stmt.op;
    const target = pathString(stmt.target);
    const actual = typeToString(targetType);
    accept(
      "error",
      absent
        ? diagMessage("loom.collection-mutation-non-collection#optional", {
            op,
            target,
            actual,
            sign: op === "+=" ? "+" : "-",
          })
        : diagMessage("loom.collection-mutation-non-collection", { op, target, actual }),
      { node: stmt, property: "target", code: "loom.collection-mutation-non-collection" },
    );
  }
}

/** An assignment whose bare head names a local (a `let` or a parameter) and no
 *  member of what the body writes (`declares`).  The local itself is immutable (`x := 2`), and a
 *  path through it (`task.status := Done`) writes only where the local is a
 *  reference to a part (`let task = tasks.get(id)`).  Returns true when it
 *  refused. */
function checkAssignThroughLocal(
  stmt: AssignOrCallStmt,
  declares: (name: string) => boolean,
  env: Env,
  accept: ValidationAcceptor,
): boolean {
  const lv = stmt.target;
  if (lv.thisRef) return false;
  const bound = env.resolve(lv.head);
  if (declares(lv.head)) {
    // The head of an assignment names the member; a reference under that name
    // would be read as the part and written as the member.
    if (lv.tail.length === 0 || !bound || !isPartReference(bound.origin)) return false;
    accept(
      "error",
      diagMessage("loom.assign-through-local#hides-member", {
        name: lv.head,
        path: pathString(lv),
      }),
      {
        node: lv,
        property: "head",
        code: "loom.assign-through-local",
      },
    );
    return true;
  }
  if (!bound) return false;
  const what = isLetStmt(bound.origin)
    ? "`let` binding"
    : isForStmt(bound.origin)
      ? "loop variable"
      : isVariantStmtArm(bound.origin)
        ? "`match` binding"
        : isParameter(bound.origin) || isApply(bound.origin) || isProjectionOn(bound.origin)
          ? "parameter"
          : undefined;
  if (what === undefined) return false;
  if (lv.tail.length === 0) {
    accept("error", diagMessage("loom.assign-to-local", { name: lv.head, what }), {
      node: lv,
      property: "head",
      code: "loom.assign-to-local",
    });
  } else if (isPartReference(bound.origin)) {
    return false;
  } else {
    accept(
      "error",
      diagMessage("loom.assign-through-local", {
        path: pathString(lv),
        name: lv.head,
        what,
        type: typeToString(bound.type),
      }),
      { node: lv, property: "head", code: "loom.assign-through-local" },
    );
  }
  return true;
}

/** Arity + per-argument type check for a store-action call
 *  (`Cart.add(42)`).  Page / component / store `action` bodies are never fed to
 *  the statement walk (that fires only for aggregate operations), so without
 *  this a wrong count or a `string` into an `int` action param would compile
 *  the .ddd and only fail the emitted frontend.  Both invocation forms are
 *  covered: the bare
 *  call STATEMENT (`Cart.add(42)` — an `AssignOrCallStmt` LValue) and the
 *  expression form (a single-suffix `PostfixChain`, e.g. `x := Cart.add(42)`).
 *  Reuses the shared `checkCallArgs` (arity + positional type, `unknown`
 *  suppression, numeric-literal promotion) under the call site's lexical env. */
export function checkStoreActionCallArgs(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    let head: string | undefined;
    let action: string | undefined;
    let args: CallArg[] | undefined;
    let argNode: AstNode = node;
    if (isAssignOrCallStmt(node)) {
      const lv = node.target;
      // `took(5)`: an action of this host, or an `action(T)` parameter.
      if (lv.call && lv.tail.length === 0)
        checkFiredAction(lv.head, lv.args, envForNode(lv), lv, accept);
      if (!lv.call || lv.tail.length !== 1) continue;
      head = lv.head;
      action = lv.tail[0];
      args = lv.args;
      argNode = lv;
    } else if (isPostfixChain(node)) {
      const h = node.head;
      const s = node.suffixes[0];
      if (!isNameRef(h) || node.suffixes.length !== 1 || !s || !isMemberSuffix(s) || !s.call)
        continue;
      head = h.name;
      action = s.member;
      args = s.args;
      argNode = s;
    } else {
      continue;
    }
    if (head === undefined || action === undefined || args === undefined) continue;
    const decl = resolveStoreAction(head, action, node, model);
    if (!decl) continue; // head names no store / action — not this check's concern
    checkCallArgs(
      decl.params,
      args,
      envForNode(argNode),
      `Store action '${head}.${action}'`,
      argNode,
      accept,
    );
  }
}

/** Whether a handler taking `takes` can be called with what the component fires:
 *  a handler without a parameter ignores the value. */
function takesFired(takes: Ty | undefined, fires: Ty | undefined): boolean {
  if (!takes) return true;
  if (!fires) return false;
  return isAssignable(fires, takes);
}

/** Per-prop type check for a page-body COMPONENT invocation
 *  (`Panel(amount: "x")` / `Panel { amount: "x" }`).  A user `component` declares
 *  typed params; without this a `string` into an `int` param would compile the
 *  .ddd and only fail the emitted frontend's tsc.  Both forms are covered: the
 *  paren call (`Panel(amount: x)` — a
 *  single-suffix `PostfixChain` `CallSuffix`, positional or named) and the brace
 *  builder (`Panel { amount: x }` — a `BuilderCall`, which record constructions
 *  also use, so a name resolving to a value object / part / payload is left to
 *  `checkConstructionArgTypes`).  A `slot` param carries markup, not a
 *  value, so it is skipped; an `action(T)` param takes a named action that
 *  accepts a `T`; optional / defaulted params need no
 *  arg, so only PROVIDED props are checked. */
export function checkComponentPropTypes(model: Model, accept: ValidationAcceptor): void {
  const checkProps = (
    comp: Component,
    provided: { name?: string; value: Expression | undefined; node: AstNode }[],
    label: string,
    use: AstNode,
  ): void => {
    const missing = comp.params.filter(
      (p, i) =>
        !p.default &&
        !["optional", "slot", "action", "unknown"].includes(paramType(p).kind) &&
        !provided.some((a, j) => (typeof a.name === "string" ? a.name === p.name : j === i)),
    );
    // A misspelled name is reported as such, not as a missing one too.
    const known = provided.every(
      (a) => typeof a.name !== "string" || comp.params.some((p) => p.name === a.name),
    );
    if (missing.length > 0 && known)
      accept(
        "error",
        diagMessage("loom.component-missing-arg", {
          label,
          missing: missing.map((p) => `'${p.name}'`).join(", "),
        }),
        { node: use, code: "loom.component-missing-arg" },
      );
    provided.forEach((arg, i) => {
      const param =
        typeof arg.name === "string"
          ? comp.params.find((p) => p.name === arg.name)
          : comp.params[i];
      if (!param) {
        // A named prop the component does not declare reaches no param and is
        // dropped from the emitted call.  An excess positional is the arity
        // check's concern.
        if (typeof arg.name === "string") {
          accept(
            "error",
            diagMessage("loom.component-unknown-arg", {
              name: arg.name,
              label,
              known: comp.params.map((p) => p.name).join(", ") || "(none)",
              suggestion: nearestName(
                arg.name,
                comp.params.map((p) => p.name),
              ),
            }),
            { node: arg.node, property: "name", code: "loom.component-unknown-arg" },
          );
        }
        return;
      }
      const expected = paramType(param);
      const fired = expected.kind === "optional" ? expected.inner : expected;
      if (fired.kind === "action") {
        const handler = arg.value ? typeOf(arg.value, envForNode(arg.node)) : undefined;
        if (
          handler?.kind === "action" &&
          !isLambda(arg.value) &&
          !takesFired(handler.arg, fired.arg)
        )
          accept(
            "error",
            diagMessage("loom.component-prop-type", {
              name: param.name,
              label,
              expected: typeToString(expected, handler),
              actual: typeToString(handler, expected),
            }),
            { node: arg.node, property: "value", code: "loom.component-prop-type" },
          );
        return;
      }
      if (expected.kind === "slot" || expected.kind === "unknown") return;
      const bad = misfit(
        arg.value,
        envForNode(arg.node),
        (t, e) => isAssignable(t, expected) || canPromoteLiteralTo(e, expected),
      );
      if (bad) {
        accept(
          "error",
          diagMessage("loom.component-prop-type", {
            name: param.name,
            label,
            expected: typeToString(expected, bad.type),
            actual: typeToString(bad.type, expected),
            branch: bad.branch,
          }),
          { node: arg.node, property: "value", code: "loom.component-prop-type" },
        );
      }
    });
  };

  for (const node of modelContents(model)) {
    // Brace form: `Panel { amount: x }`.  Skip record constructions (VO / part /
    // payload — `checkConstructionArgTypes` owns those) and walker primitives.
    if (node.$type === "BuilderCall") {
      const bc = node as BuilderCall;
      if (resolveRecordDecl(bc, model) || isWalkerPrimitive(bc.type)) continue;
      const comp = resolveComponent(bc.type, bc, model);
      if (!comp) continue;
      checkProps(
        comp,
        bc.entries.map((e) => ({
          name: typeof e.name === "string" ? e.name : undefined,
          value: e.value,
          node: e,
        })),
        `component '${bc.type}'`,
        bc,
      );
      continue;
    }
    // Paren form: `Panel(amount: x)` / `Panel(x)` — a NameRef head with a single
    // leading CallSuffix.  A name that resolves to a user FUNCTION is a call
    // (`checkExprCallArgs`' job), not a component invocation.
    if (isPostfixChain(node)) {
      const head = node.head;
      const first = node.suffixes[0];
      if (!isNameRef(head) || node.suffixes.length !== 1 || !first || !isCallSuffix(first))
        continue;
      if (freeCallFunction(head.name, envForNode(node))) continue;
      const comp = resolveComponent(head.name, node, model);
      if (!comp) continue;
      checkProps(
        comp,
        first.args.map((a) => ({
          name: typeof a.name === "string" ? a.name : undefined,
          value: a.value,
          node: a,
        })),
        `component '${head.name}'`,
        node,
      );
    }
  }
}

/** Arg-check ONE bare member-call statement (`recv.method(args)`) in a workflow
 *  or unit-`test` body.  Neither has a `this` aggregate, so — unlike `checkCallStmt` — the
 *  receiver is resolved ONLY through the body's typed lets / params (`envForNode`,
 *  with the bounded-context anchor that lets `Agg.create(…)` type as the
 *  aggregate), with no aggregate-root fallback.  The check FAILS OPEN (returns
 *  silently) whenever the receiver, an intermediate segment, or the final member
 *  doesn't resolve to a callable — workflow-body receiver typing is still partial
 *  (a repository-loaded receiver types `unknown`), so a miss must never become a
 *  false positive.  When it all resolves, args are arity/type-checked by the
 *  shared `checkCallArgs`. */
function checkLocalMemberCallStmt(lv: LValue, accept: ValidationAcceptor, admit?: ArgAdmit): void {
  const env = envForNode(lv);
  const headSym = env.resolve(lv.head);
  if (!headSym) {
    if (lv.tail.length === 1)
      checkDeclarationCall(lv.head, lv.tail[0]!, lv.args, env, lv, accept, admit);
    return;
  }
  let recv: Ty = headSym.type;
  for (let i = 0; i < lv.tail.length - 1; i++) {
    recv = stepInto(recv, lv.tail[i]!);
    if (recv.kind === "unknown") return;
  }
  const methodName = lv.tail[lv.tail.length - 1]!;
  // A nullable read (`Orders.find(…)`: `Order?`) still names its callee —
  // arity and arg types do not depend on whether the receiver was guarded.
  const row = recv.kind === "optional" ? recv.inner : recv;
  const memberNode = stepIntoNode(row, methodName);
  if (!memberNode && methodName === PATCH_METHOD && lv.tail.length === 1) {
    checkRowPatch(row, lv, env, accept);
    return;
  }
  if (!memberNode || (!isAnyOperation(memberNode) && !isFunctionDecl(memberNode))) return;
  checkCallArgs(memberNode.params, lv.args, env, `'${methodName}'`, lv, accept, admit);
}

const PATCH_METHOD = "patch";

/** Operation/function-call ARGUMENTS inside a unit /
 *  integration `test` body (`let r = Claim.create(…)` then `r.bump("x")` on
 *  `bump(k: int)`).  A `test` body is not an aggregate operation, so neither
 *  `checkStatement` (which threads `checkExprCallArgs`) nor `checkCallStmt`
 *  (which needs a `this` aggregate) ever visited it: a wrong-typed or miscounted
 *  argument reached the emitted test verbatim — `r.bump("x")` in TypeScript,
 *  `r.bump("x")` in Python — and failed only when the generated suite ran.
 *
 *  Runs the same two checks the workflow body gets: `checkExprCallArgs` over
 *  every expression-position call (`expect(r.bump("x")).toThrow()`), and the
 *  fail-open member-call-STATEMENT check over bare `r.bump("x")`.  Receivers type
 *  through the test body's lets (`envForNode`'s `test` arm).  Reuses
 *  `loom.call-arg-type` / `loom.call-arg-count`; no new code.
 *
 *  A raw string literal in an `X id` / `datetime` position is ADMITTED here, and
 *  only here: every backend's test emitter wraps it (`Ids.ProductId("0000…")`,
 *  `new Date("…")`) by the one rule in `generator/_test/arg-coercion.ts`, and the
 *  shipping examples write their tests that way (`order.addLine("0000…", 2)`). */
export function checkTestBodyCallArgs(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isTestBlock(node)) continue;
    for (const stmt of node.body) {
      if (isAssignOrCallStmt(stmt) && !stmt.op) {
        const lv = stmt.target;
        if (lv.call && lv.tail.length >= 1) {
          checkTestCalleeExists(lv, accept);
          checkLocalMemberCallStmt(lv, accept, admitTestLiteral);
        }
      }
    }
  }
}

/** `o.explode()` on an aggregate local of a `test` body must name a member:
 *  the statement renders verbatim into the compiled test. */
function checkTestCalleeExists(lv: LValue, accept: ValidationAcceptor): void {
  const head = envForNode(lv).resolve(lv.head);
  if (!head) return;
  let recv: Ty = head.type;
  for (const seg of lv.tail.slice(0, -1)) recv = stepInto(recv, seg);
  if (recv.kind === "optional") recv = recv.inner;
  if (recv.kind !== "record" || (recv.shape.of !== "aggregate" && recv.shape.of !== "part")) return;
  const member = lv.tail[lv.tail.length - 1]!;
  if (stepIntoNode(recv, member) || stepInto(recv, member).kind !== "unknown") return;
  accept(
    "error",
    diagMessage("loom.unresolved-member#on-type", { member, recv: typeToString(recv) }),
    { node: lv, code: "loom.unresolved-member" },
  );
}

/** Bare operation/function-call STATEMENTS
 *  in a workflow create/handle/on/apply body (`o.bump(x)`).  Workflow bodies
 *  run `checkConstructionArgTypes` / `checkExprCallArgs` / `checkEmit`, but a
 *  bare call statement is an `AssignOrCallStmt` LValue (not a
 *  PostfixChain), so `checkExprCallArgs` never sees it and `checkCallStmt` only
 *  runs for aggregate operations (it needs a `this` aggregate a workflow lacks).
 *  Streams the workflow member and arg-checks each MEMBER-call statement; a bare
 *  `name(args)` free call has no `this`/aggregate to resolve against and is left
 *  alone. */
export function checkWorkflowBodyCallStmts(member: AstNode, accept: ValidationAcceptor): void {
  for (const n of AstUtils.streamAst(member)) {
    if (!isAssignOrCallStmt(n)) continue;
    const lv = n.target;
    if (!lv.call || lv.tail.length < 1) continue;
    checkLocalMemberCallStmt(lv, accept);
  }
}

export function checkCallStmt(
  stmt: AssignOrCallStmt,
  agg: Host,
  op: Exclude<ActionLike, Apply>,
  env: Env,
  accept: ValidationAcceptor,
): void {
  const lv = stmt.target;
  if (isPatchStmt(stmt)) {
    checkPatch(stmt, agg, op, accept);
    return;
  }
  if (lv.tail.length === 0 && lv.call) {
    const name = lv.head;
    const fn = findFunction(agg, name);
    if (fn) {
      checkCallArgs(fn.params, lv.args, env, `Function '${name}'`, stmt, accept);
      return;
    }
    const target = findOperation(agg, name);
    if (target) {
      if (target === op) {
        accept("warning", diagMessage("loom.operation-self-call", { name }), {
          node: stmt,
          code: "loom.operation-self-call",
        });
      }
      checkCallArgs(target.params, lv.args, env, `Operation '${name}'`, stmt, accept);
      return;
    }
    // `part-operations.ts` tells of one the aggregate or another part declares.
    if (isEntityPart(agg) && declaredOutside(agg, name)) return;
    accept("error", diagMessage("loom.unresolved-call", { name, agg: agg.name }), {
      node: stmt,
      code: "loom.unresolved-call",
    });
    return;
  }
  if (lv.call) {
    // Member-call statement (`recv.method(args)`, tail.length >= 1).  Neither
    // branch above fired, so without this the chain skipped all validation and
    // an unknown/non-callable member emitted doubly-broken code (C3).  Resolve
    // the receiver through the data segments, then require the final segment to
    // name a callable operation/function on that type.
    const headSym = env.resolve(lv.head);
    const recv0: Ty = headSym ? headSym.type : lookupRootMember(agg, lv.head);
    // When the head isn't a value receiver (a param / let / aggregate member)
    // it names a domain service (`AccountReset.reset(this)`) or another
    // dotted-call form whose resolution lives elsewhere — leave those to their
    // own checks rather than mis-reporting the head.
    if (recv0.kind === "unknown") {
      if (lv.tail.length === 1)
        checkDeclarationCall(lv.head, lv.tail[0]!, lv.args, env, lv, accept);
      return;
    }
    // An operation of a part; that the part may be absent is told of where the call is
    // judged (`part-operations.ts`).
    const held = typingFor(lv).lvalueStepsAt(lv)?.[lv.tail.length];
    const part = held?.kind === "optional" ? held.inner : held;
    if (part?.kind === "record" && part.shape.of === "part") {
      const op = partOperation(part.shape.ref, lv.tail.at(-1)!);
      if (op) {
        checkCallArgs(op.params, lv.args, env, `'${op.name}'`, lv, accept);
        return;
      }
    }
    let recv: Ty = recv0;
    for (let i = 0; i < lv.tail.length - 1; i++) {
      recv = stepInto(recv, lv.tail[i]!);
      if (recv.kind === "unknown") {
        accept("error", diagMessage("loom.unresolved-member", { member: lv.tail[i] }), {
          node: lv,
          code: "loom.unresolved-member",
        });
        return;
      }
    }
    const methodName = lv.tail[lv.tail.length - 1]!;
    const memberNode = stepIntoNode(recv, methodName);
    if (!memberNode) {
      accept(
        "error",
        diagMessage("loom.unresolved-member#on-type", {
          member: methodName,
          recv: typeToString(recv),
        }),
        { node: lv, code: "loom.unresolved-member" },
      );
      return;
    }
    if (!isAnyOperation(memberNode) && !isFunctionDecl(memberNode)) {
      accept("error", diagMessage("loom.member-not-callable", { member: methodName }), {
        node: lv,
        code: "loom.member-not-callable",
      });
      return;
    }
    checkCallArgs(memberNode.params, lv.args, env, `'${methodName}'`, lv, accept);
    return;
  }
  accept("error", diagMessage("loom.bare-statement-invalid"), {
    node: stmt,
    code: "loom.bare-statement-invalid",
  });
}

export function lvalueType(lv: LValue, accept: ValidationAcceptor): Ty {
  // The target's receiver chain as the single typing pass typed it (M-T5.47):
  // `this`, then the type after each segment.  The head resolves lexically
  // (param, let, …) before the enclosing record's members — except under an
  // EXPLICIT `this.`, the whole point of which is to skip a same-named
  // parameter (`operation rename(name: string) { this.name := name }`) — and
  // except a bare head naming a member of the enclosing aggregate, which the
  // pass types as that member (M-T5.42 V4, `lvalueSteps`).
  const steps = typingFor(lv).lvalueStepsAt(lv) ?? [];
  const segs = [lv.head, ...lv.tail];
  for (let i = 0; i < segs.length; i++) {
    const t = steps[i + 1];
    if (t && t.kind !== "unknown") continue;
    // A segment that RESOLVED to a member whose own type did not (a typo'd
    // or cross-file type) is reported where that type is written, not here.
    if (
      t?.kind === "unknown" &&
      !["unresolved-name", "unresolved-member", "not-a-value"].includes(t.cause)
    )
      return T.unknown;
    if (i === 0) {
      accept("error", diagMessage("loom.unresolved-lvalue-head", { head: lv.head }), {
        node: lv,
        property: "head",
        code: "loom.unresolved-lvalue-head",
      });
    } else {
      accept("error", diagMessage("loom.unresolved-member", { member: segs[i] }), {
        node: lv,
        code: "loom.unresolved-member",
      });
    }
    return T.unknown;
  }
  return steps[segs.length]!;
}

/**
 * True if the lvalue's *final* segment names a derived member of the
 * type reachable via the path so far.  Derived members are computed
 * from state and cannot be assigned to.
 */
export function lvalueIsDerived(lv: LValue, agg: Host): boolean {
  const last = lv.tail.at(-1);
  if (last === undefined) return agg.members.some((m) => isDerivedProp(m) && m.name === lv.head);
  // The holder as the typing pass typed it, whatever the head is: a member or a
  // reference to a part.
  const at = typingFor(lv).lvalueStepsAt(lv)?.at(-2);
  const holder = at?.kind === "optional" ? at.inner : at;
  const members =
    holder?.kind === "valueobject"
      ? holder.ref?.members
      : holder?.kind === "record" && (holder.shape.of === "aggregate" || holder.shape.of === "part")
        ? holder.shape.ref.members
        : undefined;
  return (members ?? []).some((m) => isDerivedProp(m) && m.name === last);
}
