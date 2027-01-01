// `loom.precondition-caller-answer`: a `precondition` or a `requires` that uses what an
// operation which reads `currentUser` answers, directly or through a local.
//
// A gate reads a missing claim, and a role outside the catalogue, as unknown
// (`src/ir/plan/absent-claims.ts`): that holds for what the condition itself reads, and a
// policy is part of the condition.  The body of an operation means what it says, so its
// answer is not read that way.  What an operation reads in a gate of its own counts for
// nothing here: such a gate refuses the caller itself.
//
// A function and a domain service read no `currentUser` at all
// (`loom.currentuser-not-in-request-scope`, `loom.domain-service-no-principal`); a claim
// handed to one is read in the condition.

import { diagMessage } from "../../../diagnostics/messages.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  StmtIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { exprUsesCurrentUser } from "../../types/loom-ir.js";
import { type Body, eachContextBody } from "../../util/bodies.js";
import { calledKey, isOpCallExpr, isOpCallStmt } from "../../util/operation-calls.js";
import {
  walkExprDeep,
  walkStmtChildren,
  walkStmtsDeep,
  walkWorkflowStmtChildren,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** What a local holds: a claim the body read, or the answer of `operation`. */
type Holds = { claim: true } | { operation: string };
type Locals = Map<string, Holds | undefined>;

type Gate = Extract<StmtIR | WorkflowStmtIR, { kind: "precondition" | "requires" }>;
const isGate = (s: StmtIR | WorkflowStmtIR): s is Gate =>
  s.kind === "precondition" || s.kind === "requires";

export function validateCallerAnswers(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const reads = readingOperations(ctx);
  const reported = new Set<string>();
  eachContextBody(ctx, { test: "a test states what it expects", "e2e-test": "the same" }, (b) => {
    if (b.form === "expr") return;
    for (const operation of answersJudged(b, reads)) {
      const key = `${b.source} ${operation}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const { origin } = b.decl as Pick<LoomDiagnostic, "origin">;
      diags.push({
        severity: "error",
        code: "loom.precondition-caller-answer",
        message: diagMessage("loom.precondition-caller-answer", { operation }),
        source: b.source,
        ...(origin ? { origin } : {}),
      });
    }
  });
}

/** Whether the operation `key` (`calledKey`) of `agg` reads the caller outside its gates. */
type Reads = (agg: string | undefined, key: string) => boolean;

/** The operations of `ctx` that read the caller, themselves or in one they call. */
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
    for (const top of stmts)
      walkStmtsDeep(top, (s) => {
        if (isOpCallStmt(s)) call(calledKey(s));
        if (isGate(s)) return;
        walkStmtChildren(s, (e) => {
          if (exprUsesCurrentUser(e)) reading.add(at);
          walkExprDeep(e, (x) => {
            if (isOpCallExpr(x)) call(calledKey(x));
          });
        });
      });
  }
  for (let size = -1; size !== reading.size; ) {
    size = reading.size;
    for (const [at, called] of calls) if (called.some((c) => reading.has(c))) reading.add(at);
  }
  return (agg, key) => agg !== undefined && reading.has(named({ name: agg }, key));
}

/** The operations whose answer a gate of `b` uses. */
function answersJudged(b: Exclude<Body, { form: "expr" }>, reads: Reads): string[] {
  const out: string[] = [];
  const aggregate = b.aggregate?.name;

  /** What `e` was computed from: an operation's answer before a claim. */
  const heldBy = (e: ExprIR, locals: Locals): Holds | undefined => {
    let held: Holds | undefined;
    walkExprDeep(e, (x) => {
      if (held && "operation" in held) return;
      if (isOpCallExpr(x) && reads(aggregate, calledKey(x))) held = { operation: calledKey(x) };
      else if (x.kind === "ref" && x.refKind === "let") held = locals.get(x.name) ?? held;
      else if (x.kind === "ref" && x.refKind === "current-user") held ??= { claim: true };
    });
    return held;
  };

  const visit = (s: StmtIR | WorkflowStmtIR, locals: Locals): void => {
    if (isGate(s)) {
      const held = heldBy(s.expr, locals);
      if (held && "operation" in held) out.push(held.operation);
    } else if (s.kind === "let" || s.kind === "expr-let") {
      locals.set(s.name, heldBy(s.expr, locals));
    } else if (s.kind === "op-call" && s.result) {
      const judges = reads(s.aggName, s.op) || s.args.some((a) => heldBy(a, locals));
      locals.set(s.result.name, judges ? { operation: `${s.aggName}.${s.op}` } : undefined);
    }
  };
  const inStmt = (s: StmtIR, locals: Locals): void => {
    visit(s, locals);
    const inner = new Map(locals);
    walkStmtChildren(
      s,
      () => {},
      (n) => inStmt(n, inner),
    );
  };
  const inWorkflow = (s: WorkflowStmtIR, locals: Locals): void => {
    visit(s, locals);
    const inner = new Map(locals);
    walkWorkflowStmtChildren(s, { workflowStmt: (n) => inWorkflow(n, inner) });
  };
  const locals: Locals = new Map();
  if (b.form === "stmts") for (const s of b.stmts) inStmt(s, locals);
  if (b.form === "workflow") for (const s of b.stmts) inWorkflow(s, locals);
  return out;
}
