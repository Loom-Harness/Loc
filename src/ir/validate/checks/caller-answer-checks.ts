// `loom.precondition-caller-answer`: a `precondition` or a `requires` that uses what an
// operation which reads `currentUser` answers, or a sent record whose handler picks its
// answer by the caller, directly or through a local.
//
// A gate reads a missing claim, and a role outside the catalogue, as unknown
// (`src/ir/plan/absent-claims.ts`): that holds for what the condition itself reads, and a
// policy is part of the condition.  The body of an operation or a handler means what it
// says, so its answer is not read that way.  What an operation reads in a gate of its own
// counts for nothing here: such a gate refuses the caller itself.  Neither does what it
// writes or emits (`touchedBy := currentUser.id`), which is no answer, nor `can …`, which
// answers as the gate it asks about.  Of a handler its `return` alone counts: its
// reads are scoped to the caller, and the rows they find are no access rule.
//
// A function and a domain service read no `currentUser` at all
// (`loom.currentuser-not-in-request-scope`, `loom.domain-service-no-principal`); a claim
// handed to one is read in the condition.

import { diagMessage } from "../../../diagnostics/messages.js";
import { handlerFor } from "../../plan/command-bus.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  LoomModel,
  StmtIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { exprUsesCurrentUser } from "../../types/loom-ir.js";
import { type Body, type BodyExclusions, eachContextBody } from "../../util/bodies.js";
import { calledKey, isOpCallExpr } from "../../util/operation-calls.js";
import {
  mapExprChildren,
  walkExprDeep,
  walkStmtChildren,
  walkStmtsDeep,
  walkWorkflowStmtChildren,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** What a value was computed from: a claim the body read, or the `answer` of an operation or
 *  a sent record that was picked by the caller. */
type Holds = { claim: true } | { answer: string };
type Locals = Map<string, Holds | undefined>;

type Gate = Extract<StmtIR | WorkflowStmtIR, { kind: "precondition" | "requires" }>;
const isGate = (s: StmtIR | WorkflowStmtIR): s is Gate =>
  s.kind === "precondition" || s.kind === "requires";

const TESTS: BodyExclusions = {
  test: "a test states what it expects",
  "e2e-test": "a test states what it expects",
};

/** `e` without the permission queries in it. */
const outsideCan = (e: ExprIR): ExprIR =>
  e.kind === "paren" && e.can
    ? { kind: "literal", lit: "bool", value: "true" }
    : mapExprChildren(e, outsideCan);

export function validateCallerAnswers(loom: LoomModel, diags: LoomDiagnostic[]): void {
  const groups = loom.systems.map((s) => s.subdomains.flatMap((d) => d.contexts));
  for (const contexts of [...groups, loom.contexts]) {
    const answers = new CallerAnswers(contexts);
    const reported = new Set<string>();
    for (const ctx of contexts)
      eachContextBody(ctx, TESTS, (b) => {
        if (b.form === "expr") return;
        for (const answer of answers.judged(ctx, b)) {
          const key = `${b.source} ${answer}`;
          if (reported.has(key)) continue;
          reported.add(key);
          const { origin } = b.decl as Pick<LoomDiagnostic, "origin">;
          diags.push({
            severity: "error",
            code: "loom.precondition-caller-answer",
            message: diagMessage("loom.precondition-caller-answer", { answer }),
            source: b.source,
            ...(origin ? { origin } : {}),
          });
        }
      });
  }
}

type BlockBody = Exclude<Body, { form: "expr" }>;

/** Whether the caller picks what the operation `key` (`calledKey`) of `agg` answers. */
type Reads = (agg: string | undefined, key: string) => boolean;

/** Which answers of the operations and handlers of one system the caller picks. */
class CallerAnswers {
  private readonly operations = new Map<BoundedContextIR, Reads>();
  private readonly records = new Map<string, boolean>();
  constructor(private readonly contexts: readonly BoundedContextIR[]) {}

  /** The answers a gate of `b` uses. */
  judged(ctx: BoundedContextIR, b: BlockBody): string[] {
    const used: string[] = [];
    this.follow(ctx, b, (held) => used.push(held));
    return used;
  }

  /** Whether the handler of `record` picks what it answers by the caller. */
  private byCaller(context: string, record: string): boolean {
    const key = `${context}.${record}`;
    const seen = this.records.get(key);
    if (seen !== undefined) return seen;
    // Handlers that send to each other in a circle are refused (`loom.query-send-cycle`).
    this.records.set(key, false);
    const ctx = this.contexts.find((c) => c.name === context);
    const target = ctx && handlerFor(ctx, record)?.handler;
    let found = false;
    if (ctx && target) {
      const bodies: Body[] = [];
      eachContextBody(ctx, TESTS, (b) => {
        const name = "name" in b.decl ? (b.decl.name ?? "create") : undefined;
        const workflow = target.form === "workflow-create" ? target.workflow : undefined;
        if (name === target.name && b.workflow?.name === workflow) bodies.push(b);
      });
      const kinds = { commandHandler: "command-handler", queryHandler: "query-handler" } as const;
      const kind = target.form === "workflow-create" ? "workflow-create" : kinds[target.form];
      const block = bodies.find((b) => b.kind === kind);
      const answer = bodies.find(
        (b) => (b.kind === "handler-answer" || b.kind === "create-answer") && b.entry === kind,
      );
      if (answer?.form === "expr") {
        const locals: Locals =
          block && block.form !== "expr" ? this.follow(ctx, block, () => {}) : new Map();
        found = this.heldBy(ctx, undefined, answer.expr, locals) !== undefined;
      }
    }
    this.records.set(key, found);
    return found;
  }

  private reads(ctx: BoundedContextIR): Reads {
    const known = this.operations.get(ctx) ?? readingOperations(ctx);
    this.operations.set(ctx, known);
    return known;
  }

  /** What `e` was computed from: an answer before a claim. */
  private heldBy(
    ctx: BoundedContextIR,
    aggregate: string | undefined,
    e: ExprIR,
    locals: Locals,
  ): Holds | undefined {
    const reads = this.reads(ctx);
    let held: Holds | undefined;
    walkExprDeep(outsideCan(e), (x) => {
      if (held && "answer" in held) return;
      if (isOpCallExpr(x) && reads(aggregate, calledKey(x)))
        held = { answer: `operation '${calledKey(x)}'` };
      else if (x.kind === "ref" && x.refKind === "let") held = locals.get(x.name) ?? held;
      else if (x.kind === "ref" && x.refKind === "current-user") held ??= { claim: true };
    });
    return held;
  }

  /** Follow the locals of `b` in the order it runs, and name each answer a gate uses.  It
   *  returns the locals that hold something, those of a branch included: a handler may answer
   *  from the branches of its last statement. */
  private follow(ctx: BoundedContextIR, b: BlockBody, used: (answer: string) => void): Locals {
    const all: Locals = new Map();
    const aggregate = b.aggregate?.name;
    const visit = (s: StmtIR | WorkflowStmtIR, locals: Locals): void => {
      const held = (e: ExprIR) => this.heldBy(ctx, aggregate, e, locals);
      const bind = (name: string, holds: Holds | undefined): void => {
        locals.set(name, holds);
        if (holds) all.set(name, holds);
      };
      if (isGate(s)) {
        const of = held(s.expr);
        if (of && "answer" in of) used(of.answer);
      } else if (s.kind === "let" || s.kind === "expr-let") bind(s.name, held(s.expr));
      else if ("result" in s && s.result) bind(s.result.name, answered(s, held));
    };
    /** What the call or the send `s` answers holds. */
    const answered = (
      s: WorkflowStmtIR,
      held: (e: ExprIR) => Holds | undefined,
    ): Holds | undefined => {
      if (s.kind === "send")
        return this.byCaller(s.context, s.record)
          ? { answer: `handler of '${s.record}'` }
          : undefined;
      if (s.kind !== "op-call") return undefined;
      const picked = this.reads(ctx)(s.aggName, s.op) || s.args.some(held);
      return picked ? { answer: `operation '${s.aggName}.${s.op}'` } : undefined;
    };
    /** The locals inside `s`: an element of a list and the binding of a `match` arm hold what
     *  the list and the subject do. */
    const within = (s: StmtIR | WorkflowStmtIR, locals: Locals): Locals => {
      const inner = new Map(locals);
      const bind = (name: string, from: ExprIR): void => {
        const holds = this.heldBy(ctx, aggregate, from, locals);
        inner.set(name, holds);
        if (holds) all.set(name, holds);
      };
      if (s.kind === "for-each" && "iterable" in s) bind(s.var, s.iterable);
      if (s.kind === "variant-match")
        for (const arm of s.arms) if (arm.binding) bind(arm.binding, s.subject);
      return inner;
    };
    const inStmt = (s: StmtIR, locals: Locals): void => {
      visit(s, locals);
      const inner = within(s, locals);
      walkStmtChildren(
        s,
        () => {},
        (n) => inStmt(n, inner),
      );
    };
    const inWorkflow = (s: WorkflowStmtIR, locals: Locals): void => {
      visit(s, locals);
      const inner = within(s, locals);
      walkWorkflowStmtChildren(s, { workflowStmt: (n) => inWorkflow(n, inner) });
    };
    const locals: Locals = new Map();
    if (b.form === "stmts") for (const s of b.stmts) inStmt(s, locals);
    if (b.form === "workflow") for (const s of b.stmts) inWorkflow(s, locals);
    return all;
  }
}

/** What picks the answer of an operation with the body `stmts`: what it returns, what a
 *  statement around a `return` branches on, and the locals those use. */
function answering(stmts: readonly StmtIR[]): ExprIR[] {
  const picks: ExprIR[] = [];
  const lets = new Map<string, ExprIR[]>();
  for (const top of stmts)
    walkStmtsDeep(top, (s) => {
      if (s.kind === "let") lets.set(s.name, [...(lets.get(s.name) ?? []), s.expr]);
      let returns = false;
      walkStmtsDeep(s, (n) => {
        returns ||= n.kind === "return";
      });
      if (!returns) return;
      walkStmtChildren(s, (e) => picks.push(e));
    });
  // `picks` grows while it is read: a local is followed once, where it is first used.
  for (const e of picks)
    walkExprDeep(e, (x) => {
      if (x.kind !== "ref" || x.refKind !== "let") return;
      picks.push(...(lets.get(x.name) ?? []));
      lets.delete(x.name);
    });
  return picks;
}

/** The operations of `ctx` whose answer the caller picks, themselves or in one they call. */
function readingOperations(ctx: BoundedContextIR): Reads {
  const bodies = new Map<string, readonly StmtIR[]>();
  const parts = new Map<object, string>();
  const named = (a: Pick<AggregateIR, "name">, key: string): string => `${a.name}/${key}`;
  for (const a of ctx.aggregates)
    for (const p of a.parts) for (const o of p.operations ?? []) parts.set(o, p.name);
  eachContextBody(ctx, {}, (b) => {
    if (b.form !== "stmts" || !b.aggregate) return;
    if (b.kind !== "operation" && b.kind !== "part-operation") return;
    const part = parts.get(b.decl);
    bodies.set(named(b.aggregate, calledKey({ part, name: b.decl.name })), b.stmts);
  });
  const calls = new Map<string, string[]>();
  const reading = new Set<string>();
  for (const [at, stmts] of bodies) {
    const called: string[] = [];
    calls.set(at, called);
    const agg = at.slice(0, at.indexOf("/"));
    const call = (key: string): void => void called.push(named({ name: agg }, key));
    for (const e of answering(stmts)) {
      if (exprUsesCurrentUser(outsideCan(e))) reading.add(at);
      walkExprDeep(e, (x) => {
        if (isOpCallExpr(x)) call(calledKey(x));
      });
    }
  }
  for (let size = -1; size !== reading.size; ) {
    size = reading.size;
    for (const [at, called] of calls) if (called.some((c) => reading.has(c))) reading.add(at);
  }
  return (agg, key) => agg !== undefined && reading.has(named({ name: agg }, key));
}
