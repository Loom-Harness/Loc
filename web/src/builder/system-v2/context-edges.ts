// Pure walker that derives the relational structure of a BoundedContext: the
// aggregate→event / workflow→…
// relationships that turn a context's children-list into a tree.
//
// The aggregate-level walker (`aggregate-edges.ts`) is the source of truth for
// per-aggregate behaviour — we lift `rel.emits` from each aggregate into a
// context-level "aggregate → event" edge here, so the two layers stay
// consistent. Workflows walk their statement bodies for the aggregates they
// name (`Order.get(id)`) and the events they emit.

import type { AstNode } from "langium";
import type {
  Aggregate,
  AssignOrCallStmt,
  BoundedContext,
  EmitStmt,
  Expression,
  LetStmt,
  PreconditionStmt,
  RequiresStmt,
  Statement,
  Workflow,
} from "../../../../src/language/generated/ast.js";
import {
  isApply,
  isOnDecl,
  isWorkflowCreateDecl,
} from "../../../../src/language/generated/ast.js";
import { computeAggregateRelations } from "./aggregate-edges";

/** A2-S5f: a workflow body is members-only; its sequential statements live
 *  inside `create` / `on` / `apply` member bodies.  Flatten them so
 *  edge collection sees every aggregate / event touch. */
function workflowStatements(wf: Workflow): Statement[] {
  const out: Statement[] = [];
  for (const m of wf.members) {
    if (isWorkflowCreateDecl(m) || isOnDecl(m) || isApply(m)) {
      out.push(...m.body);
    }
  }
  return out;
}

export interface ContextRelations {
  /** aggregate name → set of event names emitted by its operations */
  emits: Map<string, Set<string>>;
  /** workflow name → set of aggregate names the body addresses by name
   *  (`Order.get(...)` in any expression: a statement, a let RHS, a gate, call
   *  arguments, …; not via a let-bound variable) */
  workflowUses: Map<string, Set<string>>;
  /** workflow name → set of event names the body emits */
  workflowEmits: Map<string, Set<string>>;
}

const addEdge = (m: Map<string, Set<string>>, src: string, name: string): void => {
  let set = m.get(src);
  if (!set) {
    set = new Set();
    m.set(src, set);
  }
  set.add(name);
};

/** Walk every descendant of `root` (including itself), invoking `cb`. Plain
 *  recursive object walk — used to find MemberAccess nodes whose receiver
 *  bottoms out at a NameRef of a known aggregate. */
function walkAst(root: AstNode | undefined, cb: (n: AstNode) => void): void {
  if (!root) return;
  cb(root);
  for (const key of Object.keys(root)) {
    if (key.startsWith("$")) continue;
    const v = (root as unknown as Record<string, unknown>)[key];
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item && typeof item === "object" && "$type" in item) walkAst(item as AstNode, cb);
      }
    } else if (v && typeof v === "object" && "$type" in (v as object)) {
      walkAst(v as AstNode, cb);
    }
  }
}

/** Walk an expression for any `NameRef` whose `name` is one of `targets`,
 *  used as the head of a `PostfixChain` (post grammar-flatten the receiver
 *  chain is flat). Catches `Order.find(x)`, `Order.all().count`, …. */
function collectReceiverNames(expr: Expression | undefined, targets: Set<string>, into: Set<string>): void {
  walkAst(expr, (n) => {
    if (n.$type !== "PostfixChain") return;
    const head = (n as { head?: AstNode }).head;
    if (head?.$type === "NameRef") {
      const name = (head as { name?: string }).name;
      if (name && targets.has(name)) into.add(name);
    }
  });
}

/** Statement-shape helper: yields every Expression dangling off a statement,
 *  regardless of which form it is. Keeps the workflow walker oblivious to
 *  per-form layout (one place to update if the grammar grows new statement
 *  kinds). */
function* statementExprs(s: Statement): Iterable<Expression | undefined> {
  switch (s.$type) {
    case "AssignOrCallStmt": {
      const a = s as AssignOrCallStmt;
      yield a.value;
      for (const arg of a.target.args) yield arg.value;
      return;
    }
    case "LetStmt":
      yield (s as LetStmt).expr;
      return;
    case "PreconditionStmt":
      yield (s as PreconditionStmt).expr;
      return;
    case "RequiresStmt":
      yield (s as RequiresStmt).expr;
      return;
    case "EmitStmt": {
      const e = s as EmitStmt;
      for (const f of e.fields) yield (f as { value?: Expression }).value;
      return;
    }
  }
}

/** Collect a workflow's outgoing edges:
 *
 *   - `usesAgg` — an `<Aggregate>.<op>(...)` call, as a statement or anywhere
 *                 in the body's expressions (let RHS, assign value,
 *                 requires/precondition, call args, emit field values).
 *   - `emits`   — `emit Event { ... }`.
 */
function collectWorkflow(
  wf: Workflow,
  rel: ContextRelations,
  knownAggregates: Set<string>,
): void {
  const usesAgg = new Set<string>();
  const emitsSet = new Set<string>();
  for (const s of workflowStatements(wf)) {
    if (s.$type === "AssignOrCallStmt") {
      const a = s as AssignOrCallStmt;
      // A method-call target like `Account.deposit` has LValue.head =
      // "Account" + tail = ["deposit"]. Restrict to known aggregate names so
      // we don't pick up calls on let-bound variables (whose head is the
      // local name, not the type).
      if (!a.op && a.target.tail.length > 0) {
        const head = a.target.head;
        if (knownAggregates.has(head)) usesAgg.add(head);
      }
    } else if (s.$type === "EmitStmt") {
      const ev = (s as EmitStmt).event?.$refText;
      if (ev) emitsSet.add(ev);
    }
    // An aggregate can also be named deep inside any expression on any
    // statement form — `let src = Account.get(x)` is the canonical case. Walk every dangling expression.
    for (const expr of statementExprs(s)) collectReceiverNames(expr, knownAggregates, usesAgg);
  }
  if (usesAgg.size > 0) rel.workflowUses.set(wf.name, usesAgg);
  if (emitsSet.size > 0) rel.workflowEmits.set(wf.name, emitsSet);
}

export function computeContextRelations(ctx: BoundedContext): ContextRelations {
  const rel: ContextRelations = {
    emits: new Map(),
    workflowUses: new Map(),
    workflowEmits: new Map(),
  };
  const aggregateNames = new Set<string>();
  for (const m of ctx.members) {
    if (m.$type === "Aggregate") aggregateNames.add((m as Aggregate).name);
  }

  for (const m of ctx.members) {
    if (m.$type === "Aggregate") {
      const a = m as Aggregate;
      const sub = computeAggregateRelations(a);
      // Flatten all per-operation emit sets into the aggregate's outgoing set.
      const allEmits = new Set<string>();
      for (const set of sub.emits.values()) for (const ev of set) allEmits.add(ev);
      if (allEmits.size > 0) rel.emits.set(a.name, allEmits);
    } else if (m.$type === "Workflow") {
      collectWorkflow(m as Workflow, rel, aggregateNames);
    }
  }
  return rel;
}
