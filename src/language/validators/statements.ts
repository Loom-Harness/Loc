// Operation-body statement checks: assign / collection-mutate / call,
// emit, requires / precondition / let.  Plus the `lvalueType` and
// `lvalueIsDerived` helpers that target type-resolution / derived-
// rejection logic on the lhs of an assignment.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { nearestName } from "../../util/edit-distance.js";
import type {
  ActionDecl,
  Aggregate,
  AssignOrCallStmt,
  BuilderCall,
  CallArg,
  Component,
  Create,
  Destroy,
  EmitStmt,
  Expression,
  FunctionDecl,
  LValue,
  Model,
  Operation,
  Statement,
  Store,
} from "../generated/ast.js";
import {
  isActionDecl,
  isAssignOrCallStmt,
  isCallSuffix,
  isCommandHandler,
  isComponent,
  isDerivedProp,
  isEmitStmt,
  isForStmt,
  isFunctionDecl,
  isIfLetStmt,
  isIfStmt,
  isLetStmt,
  isMatchStmt,
  isMemberSuffix,
  isNameRef,
  isOperation,
  isParameter,
  isPostfixChain,
  isPreconditionStmt,
  isRequiresStmt,
  isStore,
  isTestBlock,
  isThisRef,
  isUi,
  isWorkflow,
} from "../generated/ast.js";
import { isPatchStmt } from "../patch-stmt.js";
import {
  aggregateChainProperty,
  type Env,
  envForNode,
  findFunction,
  findOperation,
  freeCallFunction,
  isAssignable,
  lookupRootMember,
  makeEnv,
  paramType,
  resolveTypeRef,
  stepInto,
  stepIntoNode,
  T,
  type Ty,
  typeOf,
  typeToString,
} from "../type-system.js";
import { declaresDataMember } from "../typing/elaborate.js";
import { typingFor } from "../typing/shared.js";
import { isWalkerPrimitive } from "../walker-stdlib.js";
import { canPromoteLiteralTo, checkRuleNaming, envForAggregate, pathString } from "./_shared.js";
import { misfit, notBool } from "./branch-values.js";
import { recordFieldTypes, resolveRecordDecl } from "./builder-call.js";
import { modelContents } from "./model-contents.js";
import { type ArgAdmit, admitTestLiteral, checkCallArgs } from "./value-sites.js";

/** An aggregate action whose body reuses operation-body statement
 * rules: today's `operation`, plus the lifecycle `create` / `destroy`
 * keywords.  Body type-checking is identical across the three. */
type ActionLike = Operation | Create | Destroy;

export function checkOperation(op: Operation, agg: Aggregate, accept: ValidationAcceptor): void {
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
    const bad = notBool(op.when, envForAggregate(agg));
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
    if (op.private) {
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
  let env: Env = makeEnv(envForAggregate(agg), bindings, { aggregate: agg });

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
    if (op.private && index === 0) {
      accept("warning", diagMessage("loom.requires-private-operation", { name: op.name }), {
        node: op,
        property: "gates",
        index,
        code: "loom.requires-private-operation",
      });
    }
  });

  for (const stmt of op.body) {
    env = checkStatement(stmt, agg, op, env, accept);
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

export function checkDestroy(d: Destroy, agg: Aggregate, accept: ValidationAcceptor): void {
  checkActionBody(d, agg, accept);
}

/** The per-statement checks (assignment types, `precondition` / `requires`
 *  bool, `emit`, call statements) of one statement, descending into the
 *  statement lists of an `if` / `else`, `if let`, `for` and statement `match`.
 *  A nested block's `let`s are scoped to that block. */
export function checkStatement(
  stmt: Statement,
  agg: Aggregate,
  op: ActionLike,
  env: Env,
  accept: ValidationAcceptor,
): Env {
  const block = (stmts: readonly Statement[]): void => {
    let inner = env;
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
  if (isForStmt(stmt)) {
    block(stmt.body);
    return env;
  }
  if (isMatchStmt(stmt)) {
    for (const arm of stmt.varArms) block(arm.body);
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
  if (isEmitStmt(stmt)) {
    checkEmit(stmt, env, accept);
    return env;
  }
  if (isAssignOrCallStmt(stmt)) {
    checkAssignOrCall(stmt, agg, op, env, accept);
    return env;
  }
  return env;
}

export function checkAssignOrCall(
  stmt: AssignOrCallStmt,
  agg: Aggregate,
  op: ActionLike,
  env: Env,
  accept: ValidationAcceptor,
): void {
  if (!stmt.op) {
    // Bare call statement
    checkCallStmt(stmt, agg, op, env, accept);
    return;
  }
  if (checkAssignThroughLocal(stmt, agg, env, accept)) return;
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
  if (stmt.op !== ":=" && targetType.kind !== "array") {
    accept(
      "error",
      diagMessage("loom.collection-mutation-non-collection", {
        op: stmt.op,
        actual: typeToString(targetType),
      }),
      { node: stmt, property: "target", code: "loom.collection-mutation-non-collection" },
    );
  }
}

/** An assignment whose bare head names a local (a `let` or a parameter) and no
 *  member of the aggregate.  Every backend renders an assignment as a write to
 *  a member of `this` (`this._x = …`), so such a write targets a field that
 *  does not exist on every target.  Two shapes: the head IS the local
 *  (`x := 2` — locals are immutable), or the head is a local holding a part
 *  and the path writes through it (`task.status := Done`) — changing a part
 *  selected into a local has no rendering yet.  Returns true when it refused. */
function checkAssignThroughLocal(
  stmt: AssignOrCallStmt,
  agg: Aggregate,
  env: Env,
  accept: ValidationAcceptor,
): boolean {
  const lv = stmt.target;
  if (lv.thisRef || declaresDataMember(agg, lv.head)) return false;
  const bound = env.resolve(lv.head);
  if (!bound || !(isLetStmt(bound.origin) || isParameter(bound.origin))) return false;
  const what = isLetStmt(bound.origin) ? "`let` binding" : "parameter";
  if (lv.tail.length === 0) {
    accept("error", diagMessage("loom.assign-to-local", { name: lv.head, what }), {
      node: lv,
      property: "head",
      code: "loom.assign-to-local",
    });
  } else {
    accept(
      "error",
      diagMessage("loom.assign-through-local-unsupported", {
        path: pathString(lv),
        name: lv.head,
        what,
        type: typeToString(bound.type),
      }),
      { node: lv, property: "head", code: "loom.assign-through-local-unsupported" },
    );
  }
  return true;
}

/** Every `store` in the model by name, in document order.  Built once per root
 *  (a re-parse yields a new root, so edits invalidate it) so each call site is a
 *  lookup instead of a whole-model scan. */
const storeIndexByModel = new WeakMap<Model, Map<string, Store[]>>();
function storesByName(model: Model): Map<string, Store[]> {
  let idx = storeIndexByModel.get(model);
  if (!idx) {
    idx = new Map();
    for (const n of modelContents(model)) {
      if (!isStore(n)) continue;
      const list = idx.get(n.name);
      if (list) list.push(n);
      else idx.set(n.name, [n]);
    }
    storeIndexByModel.set(model, idx);
  }
  return idx;
}

/** Resolve a store-action call `<store>.<action>(args)` to its `ActionDecl`, or
 *  `undefined` when `head` names no store / `action` no action on it.  A store is
 *  a `ui` member referenced by bare name; the enclosing `ui` wins, else any store
 *  of that name in the model (matching the lowering's store index). */
function resolveStoreAction(
  head: string,
  action: string,
  node: AstNode,
  model: Model,
): ActionDecl | undefined {
  const findIn = (store: Store): ActionDecl | undefined =>
    store.decls.find((d): d is ActionDecl => isActionDecl(d) && d.name === action);
  const ui = AstUtils.getContainerOfType(node, isUi);
  if (ui) {
    for (const m of ui.members) {
      if (isStore(m) && m.name === head) {
        const a = findIn(m);
        if (a) return a;
      }
    }
  }
  for (const store of storesByName(model).get(head) ?? []) {
    const a = findIn(store);
    if (a) return a;
  }
  return undefined;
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

/** Resolve a page-body component invocation NAME to its `Component` declaration,
 *  or `undefined` when the name isn't a reachable component.  Mirrors
 *  `checkBuilderCallType`'s component resolution but returns the node (for its
 *  typed params): the enclosing `ui`'s components win, else a top-level component
 *  in the same document.  Cross-document components (workspace index) are skipped
 *  — their params aren't in hand here, so the prop check fails open on them. */
function resolveComponent(name: string, node: AstNode, model: Model): Component | undefined {
  const ui = AstUtils.getContainerOfType(node, isUi);
  if (ui) {
    for (const m of ui.members) if (isComponent(m) && m.name === name) return m;
  }
  for (const m of model.members) if (isComponent(m) && m.name === name) return m;
  return undefined;
}

/** Per-prop type check for a page-body COMPONENT invocation
 *  (`Panel(amount: "x")` / `Panel { amount: "x" }`).  A user `component` declares
 *  typed params; without this a `string` into an `int` param would compile the
 *  .ddd and only fail the emitted frontend's tsc.  Both forms are covered: the
 *  paren call (`Panel(amount: x)` — a
 *  single-suffix `PostfixChain` `CallSuffix`, positional or named) and the brace
 *  builder (`Panel { amount: x }` — a `BuilderCall`, which record constructions
 *  also use, so a name resolving to a value object / part / payload is left to
 *  `checkConstructionArgTypes`).  `slot`/`action`-typed params carry JSX / a
 *  callback, not a value, so they're skipped; optional / defaulted params need no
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
      // `slot` (JSX child) / `action` (callback) params take no value; a loose
      // `unknown` param type can't be compared.
      if (expected.kind === "slot" || expected.kind === "action" || expected.kind === "unknown")
        return;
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
            expected: typeToString(expected),
            actual: typeToString(bad.type),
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
      if (isWalkerPrimitive(bc.type) || resolveRecordDecl(bc, model)) continue;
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
  if (!headSym) return; // receiver isn't a typed local (domain service / criterion / …)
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
  if (!memberNode || (!isOperation(memberNode) && !isFunctionDecl(memberNode))) return;
  checkCallArgs(
    (memberNode as Operation | FunctionDecl).params,
    lv.args,
    env,
    `'${methodName}'`,
    lv,
    accept,
    admit,
  );
}

const PATCH_METHOD = "patch";

/** `n.patch(cmd)`: in a `commandHandler`, one command, each of whose fields
 *  but the row's id names a field an update may write. */
function checkRowPatch(row: Ty, lv: LValue, env: Env, accept: ValidationAcceptor): void {
  if (row.kind !== "record" || row.shape.of !== "aggregate") return;
  const agg = row.shape.ref;
  const refuse = (reason: string): void =>
    accept("error", diagMessage("loom.operation-patch#call", { label: "'patch'", reason }), {
      node: lv,
      code: "loom.operation-patch",
    });
  const [only] = lv.args;
  const actual = only && !only.name && lv.args.length === 1 ? typeOf(only.value, env) : undefined;
  const record =
    actual?.kind === "record" && actual.shape.of === "payload" ? actual.shape.ref : undefined;
  if (record?.kind !== "command" || !AstUtils.getContainerOfType(lv, isCommandHandler)) {
    refuse("it takes one 'command', in a 'commandHandler'");
    return;
  }
  for (const [name, type] of recordFieldTypes(record)) {
    if (name === "id" || (type.kind === "id" && type.name === agg.name)) continue;
    const field = aggregateChainProperty(agg, name);
    if (!field) {
      refuse(`field '${name}' of '${record.name}' names no field of '${agg.name}'`);
      continue;
    }
    if (field.access && UNPATCHABLE.has(field.access)) {
      refuse(`'${name}' is ${field.access}, which no update writes`);
    }
    if (field.provenanced) refuse(`'${name}' is provenanced; write it through an operation`);
    const expected = resolveTypeRef(field.type);
    const value = type.kind === "optional" ? type.inner : type;
    if (expected.kind !== "unknown" && value.kind !== "unknown" && !isAssignable(value, expected)) {
      refuse(
        `field '${name}' of '${record.name}' is ${typeToString(type)}, '${agg.name}.${name}' is ${typeToString(expected)}`,
      );
    }
  }
}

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

export function checkEmit(stmt: EmitStmt, env: Env, accept: ValidationAcceptor): void {
  const ev = stmt.event?.ref;
  if (!ev) return;
  const declared = new Map(ev.fields.map((f) => [f.name, resolveTypeRef(f.type)] as const));
  const seen = new Set<string>();
  for (const f of stmt.fields) {
    seen.add(f.name);
    const expected = declared.get(f.name);
    if (!expected) {
      accept(
        "error",
        diagMessage("loom.emit-unknown-field", {
          evName: ev.name,
          f: f.name,
          suggestion: nearestName(f.name, declared.keys()),
        }),
        {
          node: f,
          property: "name",
          code: "loom.emit-unknown-field",
        },
      );
      continue;
    }
    // Suppress on `unknown` like the sibling gates (`checkAssignOrCall`,
    // `checkDerived`, …): an unresolvable value (e.g. a typo'd bare name)
    // is reported once at its source by `checkUnknownNameRefs` /
    // `checkUnknownMemberAccess`.  Without this guard `checkEmit` was the
    // only typo catch in emit args, and it produced a second, misleading
    // "expects X but got unknown" error (finding 1 / A2.2).
    // Admit literal promotion (`amount: 5` into a `money` field) exactly as
    // `checkPropertyDefault` / `checkDerived` / `:=` do — otherwise emit args
    // reject the same ergonomic numeric-literal forms defaults accept (C1).
    const bad = misfit(
      f.value,
      env,
      (t, e) => isAssignable(t, expected) || canPromoteLiteralTo(e, expected),
    );
    if (bad) {
      accept(
        "error",
        diagMessage("loom.emit-field-type", {
          name: f.name,
          expected: typeToString(expected),
          actual: typeToString(bad.type),
          branch: bad.branch,
        }),
        { node: f, property: "value", code: "loom.emit-field-type" },
      );
    }
  }
  // A workflow body's omission is reported once, by
  // `loom.workflow-emit-missing-field`.
  const inWorkflow = AstUtils.getContainerOfType(stmt, isWorkflow) !== undefined;
  for (const [name, type] of declared) {
    // An optional field left out is filled with `null` at lowering; a required
    // one has no value to construct the event with.
    if (!seen.has(name) && type.kind !== "optional" && !inWorkflow) {
      accept("error", diagMessage("loom.emit-field-missing", { name }), {
        node: stmt,
        property: "event",
        code: "loom.emit-field-missing",
      });
    }
  }
}

/** The field access modifiers a request never writes on update. */
const UNPATCHABLE = new Set(["immutable", "managed", "token", "internal"]);

/** `patch(a, b)`: the body statement of `operation update`, naming every
 *  parameter once, each the same-named writable field.  A parameter left out
 *  of it would be required while the rest are optional, and a second
 *  operation name would leave the frozen backends' update seam behind. */
function checkPatch(
  stmt: AssignOrCallStmt,
  agg: Aggregate,
  op: ActionLike,
  accept: ValidationAcceptor,
): void {
  const refuse = (reason: string, node: AstNode = stmt): void =>
    accept("error", diagMessage("loom.operation-patch", { reason }), {
      node,
      code: "loom.operation-patch",
    });
  if (!isOperation(op) || op.name !== "update" || op.private || op.extern || op.returnType) {
    refuse("it belongs to a public 'operation update(…)' that returns nothing");
    return;
  }
  if (stmt.$container !== op) refuse("it stands at the top level of the body");
  if (op.body.filter(isPatchStmt).indexOf(stmt) > 0) refuse("one body has one 'patch'");
  const params = new Map(op.params.map((p) => [p.name, p] as const));
  const named = new Set<string>();
  for (const arg of stmt.target.args) {
    const value = arg.value;
    if (arg.name || !isNameRef(value) || !params.has(value.name)) {
      refuse("each argument is the bare name of a parameter", arg);
      continue;
    }
    const name = value.name;
    if (named.has(name)) refuse(`'${name}' is named twice`, arg);
    named.add(name);
    const field = aggregateChainProperty(agg, name);
    if (!field) {
      refuse(`'${agg.name}' has no field '${name}'`, arg);
    } else if (field.access && UNPATCHABLE.has(field.access)) {
      refuse(`'${name}' is ${field.access}, which no update writes`, arg);
    }
    if (params.get(name)?.default) refuse(`parameter '${name}' has a default`, arg);
  }
  const unnamed = op.params.filter((p) => !named.has(p.name)).map((p) => p.name);
  if (unnamed.length > 0) refuse(`it must name every parameter; missing: ${unnamed.join(", ")}`);
}

export function checkCallStmt(
  stmt: AssignOrCallStmt,
  agg: Aggregate,
  op: ActionLike,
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
    // it names a domain service, criterion, external, or other dotted-call
    // form (`AccountReset.reset(this)`) whose resolution lives elsewhere —
    // leave those to their own checks rather than mis-reporting the head.
    if (recv0.kind === "unknown") return;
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
    if (!isOperation(memberNode) && !isFunctionDecl(memberNode)) {
      accept("error", diagMessage("loom.member-not-callable", { member: methodName }), {
        node: lv,
        code: "loom.member-not-callable",
      });
      return;
    }
    checkCallArgs(
      (memberNode as Operation | FunctionDecl).params,
      lv.args,
      env,
      `'${methodName}'`,
      lv,
      accept,
    );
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
export function lvalueIsDerived(lv: LValue, agg: Aggregate): boolean {
  if (lv.tail.length === 0) {
    // Direct head reference — check root members
    for (const m of agg.members) {
      if (isDerivedProp(m) && m.name === lv.head) return true;
    }
    return false;
  }
  // Walk the path, last segment matters
  let cur: Ty = lookupRootMember(agg, lv.head);
  for (let i = 0; i < lv.tail.length - 1; i++) {
    cur = stepInto(cur, lv.tail[i]!);
  }
  const lastSegment = lv.tail[lv.tail.length - 1]!;
  if (cur.kind === "record" && (cur.shape.of === "aggregate" || cur.shape.of === "part")) {
    for (const m of cur.shape.ref.members) {
      if (isDerivedProp(m) && m.name === lastSegment) return true;
    }
  }
  if (cur.kind === "valueobject") {
    for (const m of cur.ref?.members ?? []) {
      if (isDerivedProp(m) && m.name === lastSegment) return true;
    }
  }
  return false;
}
