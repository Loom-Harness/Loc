// One shared, exhaustively-`never`-checked IR child-walker.
//
// Hand-copied traversals across `ir/validate`, `ir/util` and `ir/types` each
// lag the IR by a different set of node kinds (`convert.value`,
// `list.elements`, lambda `block` bodies, `match` arms, half the
// `WorkflowStmtIR` kinds), and a missed child is a silent traversal dead-zone:
// a `currentUser` hidden in a `match` arm never threads the auth param; a
// `repo-read` inside a for-each body never derives a read-repo; a `files.put`
// nested in a loop never trips its capability gate.  Hence one seam.
//
// `walk{Expr,Stmt,WorkflowStmt}Children` are SHALLOW,
// one-level child visitors whose `switch` covers every kind of its union and
// ends in a `never` assignment — so adding a new `ExprIR` / `StmtIR` /
// `WorkflowStmtIR` kind fails `tsc` (and the `walk-completeness` property test)
// until its children are wired here, ONCE, instead of in five drifting copies.
//
// The `walk*Deep` recursive helpers are what most call sites actually want
// (visit every reachable sub-expression); they are defined purely in terms of
// the shallow visitors, so the exhaustiveness guarantee flows through them.
//
// Layering: this file lives in `ir/util/` and imports ONLY types from
// `ir/types/loom-ir.ts` (`import type`, erased at emit — no runtime edge), so
// it may be consumed from anywhere in `ir/` (and downstream) without inverting
// the pipeline.  `loom-ir.ts` itself value-imports `walkExprDeep` from here to
// implement its `*UsesCurrentUser` family; that back-edge is type-only in the
// reverse direction, so no runtime cycle forms.

import type { ExprIR, StmtIR, TestStmtIR, WorkflowStmtIR } from "../types/loom-ir.js";

/** Callbacks for {@link walkExprChildren}.  An expression's immediate children
 *  are other expressions, EXCEPT a block-body lambda whose `block` holds
 *  `StmtIR` statements — hence the two channels. */
export interface ExprChildVisitor {
  /** Every immediate child *expression*. */
  expr?: (child: ExprIR) => void;
  /** Every immediate child *statement* (block-body lambda only). */
  stmt?: (child: StmtIR) => void;
}

/** Callbacks for {@link walkWorkflowStmtChildren}.  A workflow statement's
 *  children are expressions PLUS the nested workflow-statement bodies that
 *  `for-each` / `if-let` / `variant-match` carry. */
export interface WorkflowStmtChildVisitor {
  /** Every immediate child expression. */
  expr?: (child: ExprIR) => void;
  /** Every immediate nested workflow statement (for-each / if-let /
   *  variant-match bodies). */
  workflowStmt?: (child: WorkflowStmtIR) => void;
}

/**
 * Visit the immediate children of an expression — one level only.
 *
 * Exhaustive over every `ExprIR.kind`; the trailing `never` assignment makes a
 * newly-added kind a compile error here until its children are declared.  Leaf
 * kinds (`literal`, `this`, `id`, `ref`, `action-ref`) intentionally have no
 * children and are listed so the switch stays total.
 */
export function walkExprChildren(e: ExprIR, v: ExprChildVisitor): void {
  const expr = v.expr;
  const stmt = v.stmt;
  switch (e.kind) {
    case "literal":
    case "this":
    case "id":
    case "ref":
      // Leaves — no child expressions.
      break;
    case "action-ref":
      for (const a of e.callArgs ?? []) expr?.(a);
      break;
    case "modelText":
      for (const val of e.values ?? []) expr?.(val.expr);
      break;
    case "member":
      expr?.(e.receiver);
      break;
    case "method-call":
      expr?.(e.receiver);
      for (const a of e.args) expr?.(a);
      break;
    case "call":
      if (e.callKind === "part-operation") expr?.(e.on);
      for (const a of e.args) expr?.(a);
      // The per-primitive `style: { … }` escape hatch carries ExprIR values —
      // an easily-missed child slot.
      for (const s of e.style?.entries ?? []) expr?.(s.value);
      break;
    case "lambda":
      if (e.body) expr?.(e.body);
      // Block-body lambdas (`x => { … }`) carry StmtIR statements — the child
      // slot every prior walkExpr copy dropped on the floor.
      for (const s of e.block ?? []) stmt?.(s);
      break;
    case "new":
    case "object":
      for (const f of e.fields) expr?.(f.value);
      break;
    case "list":
      for (const el of e.elements) expr?.(el);
      break;
    case "authz-filter":
      // Authorization sentinel: every decision (`deny`) is a childless leaf.
      break;
    case "exists":
      // The quantified predicate — it reads the bound row, the enclosing row,
      // params and the principal, all of which a collector must see.
      expr?.(e.where);
      break;
    case "paren":
      expr?.(e.inner);
      break;
    case "unary":
      expr?.(e.operand);
      break;
    case "binary":
      expr?.(e.left);
      expr?.(e.right);
      break;
    case "ternary":
      expr?.(e.cond);
      expr?.(e.then);
      expr?.(e.otherwise);
      break;
    case "coalesce":
      expr?.(e.left);
      expr?.(e.fallback);
      break;
    case "convert":
      expr?.(e.value);
      break;
    case "duration":
      expr?.(e.amount);
      break;
    case "i18nFormat":
      // Transparent i18n wrapper — its only child is the wrapped hole expr.
      expr?.(e.inner);
      break;
    case "match":
      if (e.subject) expr?.(e.subject);
      for (const a of e.arms) {
        expr?.(a.cond);
        expr?.(a.value);
      }
      for (const a of e.variantArms) expr?.(a.value);
      if (e.otherwise) expr?.(e.otherwise);
      break;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
    }
  }
}

/**
 * Visit the immediate child *expressions* of an operation-body statement — one
 * level only.  Almost every `StmtIR` kind carries only expression children (a
 * nested lambda block is reached by descending into the child expression, not
 * here); the exceptions are `variant-match` (arm / else bodies), `if` (then /
 * else bodies) and `for-each`, which nest further statements — those are delivered
 * through the optional `nestedStmt` channel.
 * Exhaustive + `never`-checked.
 */
export function walkStmtChildren(
  s: StmtIR,
  visit: (child: ExprIR) => void,
  nestedStmt?: (child: StmtIR) => void,
): void {
  switch (s.kind) {
    case "precondition":
    case "requires":
    case "let":
    case "expression":
      visit(s.expr);
      break;
    case "assign":
    case "add":
    case "remove":
      if (s.target.into) visit(s.target.into.ref);
      visit(s.value);
      break;
    case "return":
      visit(s.value);
      break;
    case "emit":
      if (s.inOrg) visit(s.inOrg);
      for (const f of s.fields) visit(f.value);
      break;
    case "append":
      for (const a of s.args) visit(a.value);
      break;
    case "call":
      for (const a of s.args) visit(a);
      break;
    case "variant-match":
      visit(s.subject);
      for (const a of s.arms) for (const st of a.body) nestedStmt?.(st);
      for (const st of s.elseBody ?? []) nestedStmt?.(st);
      break;
    case "for-each":
      visit(s.iterable);
      for (const st of s.body) nestedStmt?.(st);
      break;
    case "if":
      visit(s.cond);
      for (const st of s.thenBody) nestedStmt?.(st);
      for (const st of s.elseBody ?? []) nestedStmt?.(st);
      break;
    default: {
      const _exhaustive: never = s;
      void _exhaustive;
    }
  }
}

/**
 * Visit the immediate children of a workflow-body statement — one level only.
 *
 * Exhaustive over every `WorkflowStmtIR.kind`.  Unlike the operation-body
 * `StmtIR`, five kinds nest further workflow statements (`for-each.body`,
 * `if-let` / `if` `thenBody`/`elseBody`, `variant-match` arm / else bodies,
 * `with-tenant` body), delivered through the `workflowStmt` channel;
 * expression children go through `expr`.  The trailing `never` makes a new
 * workflow-statement kind a compile error until wired.
 */
export function walkWorkflowStmtChildren(s: WorkflowStmtIR, v: WorkflowStmtChildVisitor): void {
  const expr = v.expr;
  const wf = v.workflowStmt;
  switch (s.kind) {
    case "precondition":
    case "requires":
    case "expr-let":
      expr?.(s.expr);
      break;
    case "assign":
      expr?.(s.value);
      break;
    case "emit":
    case "factory-let":
      for (const f of s.fields) expr?.(f.value);
      break;
    case "repo-let":
    case "op-call":
      for (const a of s.args) expr?.(a);
      break;
    case "repo-delete":
      expr?.(s.entity);
      break;
    case "history-let":
    case "event-stream-let":
      expr?.(s.id);
      break;
    case "instance-let":
      if (s.read.op === "one") expr?.(s.read.key);
      break;
    case "projection-let":
      if (s.read.op === "one") expr?.(s.read.key);
      for (const a of s.args ?? []) expr?.(a);
      break;
    case "repo-run":
      for (const a of s.retrievalArgs) expr?.(a);
      if (s.page?.offset) expr?.(s.page.offset);
      if (s.page?.limit) expr?.(s.page.limit);
      break;
    case "resource-call":
    case "domain-service-call":
      expr?.(s.call);
      break;
    case "for-each":
      if (s.over === "rows") expr?.(s.iterable);
      for (const st of s.body) wf?.(st);
      break;
    case "if-let":
      for (const a of s.retrievalArgs) expr?.(a);
      for (const st of s.thenBody) wf?.(st);
      for (const st of s.elseBody ?? []) wf?.(st);
      break;
    case "if":
      expr?.(s.cond);
      for (const st of s.thenBody) wf?.(st);
      for (const st of s.elseBody ?? []) wf?.(st);
      break;
    case "variant-match":
      expr?.(s.subject);
      for (const arm of s.arms) for (const st of arm.body) wf?.(st);
      for (const st of s.elseBody ?? []) wf?.(st);
      break;
    case "not-found":
      break;
    case "send":
      for (const f of s.fields) expr?.(f.value);
      break;
    case "fail":
      expr?.(s.value);
      break;
    case "with-tenant":
      expr?.(s.org);
      for (const st of s.body) wf?.(st);
      break;
    case "with-user":
      for (const st of s.body) wf?.(st);
      break;
    default: {
      const _exhaustive: never = s;
      void _exhaustive;
    }
  }
}

// ---------------------------------------------------------------------------
// Structural maps — the IR→IR twins of the shallow visitors.  A rewrite
// (substitute a ref, desugar a node) that hand-rebuilds each kind drifts the
// same way a hand-rolled visitor does: a kind it does not list is returned
// unchanged, with the rewrite silently skipped beneath it.
// ---------------------------------------------------------------------------

/**
 * Rebuild `e` with every immediate child expression replaced by `f(child)` —
 * one level, every other field kept.  A block-bodied lambda's statements are
 * rebuilt with {@link mapStmtChildExprs}, so `f` reaches their expressions too.
 * A recursive rewrite is `f` calling back into this function.
 *
 * Exhaustive + `never`-checked over every `ExprIR.kind`, child slot for child
 * slot with {@link walkExprChildren}.
 */
export function mapExprChildren(e: ExprIR, f: (child: ExprIR) => ExprIR): ExprIR {
  switch (e.kind) {
    case "literal":
    case "this":
    case "id":
    case "ref":
      return e;
    case "action-ref":
      return e.callArgs ? { ...e, callArgs: e.callArgs.map(f) } : e;
    case "modelText":
      return e.values
        ? { ...e, values: e.values.map((val) => ({ ...val, expr: f(val.expr) })) }
        : e;
    case "member":
      return { ...e, receiver: f(e.receiver) };
    case "method-call":
      return { ...e, receiver: f(e.receiver), args: e.args.map(f) };
    case "call":
      return {
        ...e,
        ...(e.callKind === "part-operation" ? { on: f(e.on) } : {}),
        args: e.args.map(f),
        ...(e.style
          ? { style: { entries: e.style.entries.map((s) => ({ ...s, value: f(s.value) })) } }
          : {}),
      };
    case "lambda":
      return {
        ...e,
        ...(e.body ? { body: f(e.body) } : {}),
        ...(e.block ? { block: e.block.map((s) => mapStmtChildExprs(s, f)) } : {}),
      };
    case "new":
      return { ...e, fields: e.fields.map((fl) => ({ ...fl, value: f(fl.value) })) };
    case "object":
      return { ...e, fields: e.fields.map((fl) => ({ ...fl, value: f(fl.value) })) };
    case "list":
      return { ...e, elements: e.elements.map(f) };
    case "authz-filter":
      return e;
    case "exists":
      return { ...e, where: f(e.where) };
    case "paren":
      return { ...e, inner: f(e.inner) };
    case "unary":
      return { ...e, operand: f(e.operand) };
    case "binary":
      return { ...e, left: f(e.left), right: f(e.right) };
    case "ternary":
      return {
        ...e,
        cond: f(e.cond),
        // biome-ignore lint/suspicious/noThenProperty: `then` is the IR ternary's branch field, not a thenable.
        then: f(e.then),
        otherwise: f(e.otherwise),
      };
    case "coalesce":
      return { ...e, left: f(e.left), fallback: f(e.fallback) };
    case "convert":
      return { ...e, value: f(e.value) };
    case "duration":
      return { ...e, amount: f(e.amount) };
    case "i18nFormat":
      return { ...e, inner: f(e.inner) };
    case "match":
      return {
        ...e,
        ...(e.subject ? { subject: f(e.subject) } : {}),
        arms: e.arms.map((a) => ({ ...a, cond: f(a.cond), value: f(a.value) })),
        variantArms: e.variantArms.map((a) => ({ ...a, value: f(a.value) })),
        ...(e.otherwise ? { otherwise: f(e.otherwise) } : {}),
      };
    default: {
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/**
 * Rebuild an operation-body statement with every child expression replaced by
 * `f(child)`; nested `if` / `for-each` / `variant-match` bodies are rebuilt the same way, so
 * `f` reaches every expression the statement holds.  Exhaustive +
 * `never`-checked, slot for slot with {@link walkStmtChildren}.
 */
export function mapStmtChildExprs(s: StmtIR, f: (child: ExprIR) => ExprIR): StmtIR {
  const body = (stmts: StmtIR[]): StmtIR[] => stmts.map((n) => mapStmtChildExprs(n, f));
  switch (s.kind) {
    case "precondition":
    case "requires":
    case "let":
    case "expression":
      return { ...s, expr: f(s.expr) };
    case "assign":
    case "add":
    case "remove": {
      const { into } = s.target;
      return {
        ...s,
        ...(into ? { target: { ...s.target, into: { ...into, ref: f(into.ref) } } } : {}),
        value: f(s.value),
      };
    }
    case "return":
      return { ...s, value: f(s.value) };
    case "emit":
      return {
        ...s,
        ...(s.inOrg ? { inOrg: f(s.inOrg) } : {}),
        fields: s.fields.map((fl) => ({ ...fl, value: f(fl.value) })),
      };
    case "append":
      return { ...s, args: s.args.map((a) => ({ ...a, value: f(a.value) })) };
    case "call":
      return { ...s, args: s.args.map(f) };
    case "variant-match":
      return {
        ...s,
        subject: f(s.subject),
        arms: s.arms.map((a) => ({ ...a, body: body(a.body) })),
        ...(s.elseBody ? { elseBody: body(s.elseBody) } : {}),
      };
    case "for-each":
      return { ...s, iterable: f(s.iterable), body: body(s.body) };
    case "if":
      return {
        ...s,
        cond: f(s.cond),
        thenBody: body(s.thenBody),
        ...(s.elseBody ? { elseBody: body(s.elseBody) } : {}),
      };
    default: {
      const _exhaustive: never = s;
      return _exhaustive;
    }
  }
}

// ---------------------------------------------------------------------------
// Recursive helpers — visit EVERY reachable sub-expression.  Defined purely in
// terms of the shallow visitors above, so they inherit the exhaustiveness
// guarantee.  These are what most call sites want.
// ---------------------------------------------------------------------------

/** `s` with each statement list nested in it replaced by `f` of it, one level only. */
export function mapWorkflowBlocks(
  s: WorkflowStmtIR,
  f: (block: WorkflowStmtIR[]) => WorkflowStmtIR[],
): WorkflowStmtIR {
  switch (s.kind) {
    case "for-each":
    case "with-tenant":
    case "with-user":
      return { ...s, body: f(s.body) };
    case "if":
    case "if-let":
      return { ...s, thenBody: f(s.thenBody), ...(s.elseBody ? { elseBody: f(s.elseBody) } : {}) };
    case "variant-match":
      return {
        ...s,
        arms: s.arms.map((a) => ({ ...a, body: f(a.body) })),
        ...(s.elseBody ? { elseBody: f(s.elseBody) } : {}),
      };
    case "precondition":
    case "requires":
    case "expr-let":
    case "assign":
    case "emit":
    case "factory-let":
    case "repo-let":
    case "repo-run":
    case "op-call":
    case "repo-delete":
    case "history-let":
    case "event-stream-let":
    case "instance-let":
    case "projection-let":
    case "resource-call":
    case "domain-service-call":
    case "send":
    case "fail":
    case "not-found":
      return s;
    default: {
      const unhandled: never = s;
      return unhandled;
    }
  }
}

/** Visit `e` and every sub-expression reachable from it, descending through
 *  block-body lambda statements too. */
export function walkExprDeep(e: ExprIR | undefined, visit: (e: ExprIR) => void): void {
  if (!e) return;
  visit(e);
  walkExprChildren(e, {
    expr: (c) => walkExprDeep(c, visit),
    stmt: (s) => walkStmtExprsDeep(s, visit),
  });
}

/** Visit every expression reachable from an operation-body statement. */
export function walkStmtExprsDeep(s: StmtIR, visit: (e: ExprIR) => void): void {
  walkStmtChildren(
    s,
    (c) => walkExprDeep(c, visit),
    (n) => walkStmtExprsDeep(n, visit),
  );
}

/** Visit every expression reachable from a test-body statement: an
 *  assertion's subject, every expression of an ordinary statement (nested
 *  blocks included), and none for a principal switch (`as { … }` carries
 *  only literal claims). */
export function walkTestStmtExprsDeep(s: TestStmtIR, visit: (e: ExprIR) => void): void {
  switch (s.kind) {
    case "expect":
    case "expect-throws":
      walkExprDeep(s.expr, visit);
      return;
    case "principal":
    case "org-context":
    case "advance":
    case "settle":
    case "expect-park":
    case "fail-send":
      return;
    default:
      walkStmtExprsDeep(s, visit);
  }
}

/**
 * Visit `s` and every operation-body statement nested inside it.
 *
 * Descends BOTH nesting channels: the branch bodies an `if` / `variant-match`
 * carries, and the block bodies of the lambdas its expressions carry (`onClick:
 * e => { … }` in a page body).  The statement-level twin of
 * {@link walkStmtExprsDeep} — needed by any predicate asking "does this body
 * contain a statement of kind X anywhere", where a hand-rolled recursion is
 * exactly the drifting copy this module exists to prevent.
 */
export function walkStmtDeep(s: StmtIR, visit: (s: StmtIR) => void): void {
  visit(s);
  walkStmtChildren(
    s,
    (c) => walkExprStmtsDeep(c, visit),
    (n) => walkStmtDeep(n, visit),
  );
}

/** Visit every operation-body statement reachable from an EXPRESSION — i.e.
 *  the block bodies of the lambdas it carries, at any depth. */
export function walkExprStmtsDeep(e: ExprIR | undefined, visit: (s: StmtIR) => void): void {
  if (!e) return;
  walkExprChildren(e, {
    expr: (c) => walkExprStmtsDeep(c, visit),
    stmt: (s) => walkStmtDeep(s, visit),
  });
}

/** Visit every expression reachable from a workflow-body statement, descending
 *  through `for-each` / `if-let` / `variant-match` nested bodies. */
export function walkWorkflowStmtExprsDeep(s: WorkflowStmtIR, visit: (e: ExprIR) => void): void {
  walkWorkflowStmtChildren(s, {
    expr: (c) => walkExprDeep(c, visit),
    workflowStmt: (c) => walkWorkflowStmtExprsDeep(c, visit),
  });
}

/** Visit every expression reachable from `s`'s OWN expression slots, without
 *  descending into the workflow statements a `for-each` / `if-let` /
 *  `variant-match` nests.  The
 *  per-statement half of {@link walkWorkflowStmtExprsDeep}, for a consumer that
 *  visits the nested statements itself (because it attributes each expression
 *  to the statement — or the scope — that holds it). */
export function walkWorkflowStmtOwnExprsDeep(s: WorkflowStmtIR, visit: (e: ExprIR) => void): void {
  walkWorkflowStmtChildren(s, { expr: (c) => walkExprDeep(c, visit) });
}

/** Visit `s` and every workflow-body statement nested inside it, descending
 *  through the `for-each` / `if-let` / `variant-match` bodies.
 *
 *  The statement-level twin of {@link walkWorkflowStmtExprsDeep}: that one
 *  yields EXPRESSIONS (and is what an expression scan wants), this one yields
 *  the STATEMENTS themselves — needed by any predicate that asks "does this
 *  body contain a statement of kind X anywhere", where a hand-rolled recursion
 *  is exactly the drifting copy this module exists to prevent. */
export function walkWorkflowStmtsDeep(s: WorkflowStmtIR, visit: (s: WorkflowStmtIR) => void): void {
  visit(s);
  walkWorkflowStmtChildren(s, { workflowStmt: (c) => walkWorkflowStmtsDeep(c, visit) });
}

/** Every `emit` statement anywhere in a workflow body — top level, `for-each`
 *  bodies, both `if-let` branches and every `match` arm — in source order.
 *
 *  The one answer to "does this workflow emit, and which events?".  A
 *  top-level-only `statements.some((st) => st.kind === "emit")` missed an
 *  `emit` nested in an `if let … { }` / `else` branch, so the emitter rendered
 *  the push onto a `workflowEvents` list it never declared nor dispatched
 *  (claims-eval D4). */
export function workflowEmits(
  statements: readonly WorkflowStmtIR[],
): Extract<WorkflowStmtIR, { kind: "emit" }>[] {
  const out: Extract<WorkflowStmtIR, { kind: "emit" }>[] = [];
  for (const root of statements)
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind === "emit") out.push(st);
    });
  return out;
}

/** Visit `s` and every operation-body statement nested inside it — the
 *  `variant-match` arm / else bodies AND the statement blocks of any
 *  block-bodied lambda reachable from its expressions.
 *
 *  The `StmtIR` twin of {@link walkWorkflowStmtsDeep}.  Any check that asks
 *  "does this body contain a statement of kind X anywhere" wants this rather
 *  than a hand-rolled recursion — a nested `let`/`emit` inside a lambda block
 *  is exactly the traversal dead-zone this module exists to prevent. */
export function walkStmtsDeep(s: StmtIR, visit: (s: StmtIR) => void): void {
  visit(s);
  walkStmtChildren(
    s,
    (e) =>
      walkExprDeep(e, (sub) =>
        walkExprChildren(sub, { stmt: (nested) => walkStmtsDeep(nested, visit) }),
      ),
    (n) => walkStmtsDeep(n, visit),
  );
}
