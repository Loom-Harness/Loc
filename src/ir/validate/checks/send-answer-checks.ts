// What a body may do with an aggregate a sent query answers.
//
// `let v = send VisitOf { … }` binds the handler's answer, which for an aggregate
// is its response record: the caller's principal has been applied to it, and it
// carries the fields the response declares.  It is no `Visit`: it has none of the
// aggregate's functions, no field the response leaves out, and a domain service or
// a function that takes the aggregate cannot take it.  The type says `Visit` all
// the same, so each such use is refused here.

import { diagMessage } from "../../../diagnostics/messages.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedLoomModel,
  EntityPartIR,
  ExprIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import { eachContextBody } from "../../util/bodies.js";
import { declaredResponseFor } from "../../util/declared-response.js";
import {
  walkExprChildren,
  walkStmtExprsDeep,
  walkWorkflowStmtChildren,
  walkWorkflowStmtsDeep,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The context whose aggregate each binding holds an answer of. */
type Answers = Map<string, BoundedContextIR>;

/** The aggregate or part a value of type `t` is, or lists. */
function entityIn(
  t: TypeIR | undefined,
  ctx: BoundedContextIR,
): AggregateIR | EntityPartIR | undefined {
  if (t?.kind === "optional") return entityIn(t.inner, ctx);
  if (t?.kind === "array") return entityIn(t.element, ctx);
  if (t?.kind === "union")
    return t.variants.map((v) => entityIn(v, ctx)).find((found) => found !== undefined);
  if (t?.kind !== "entity") return undefined;
  return (
    ctx.aggregates.find((a) => a.name === t.name) ??
    ctx.aggregates.flatMap((a) => a.parts).find((p) => p.name === t.name)
  );
}

/** The context `e` holds an answer of, or undefined for any other value: a
 *  binding of one, a contained part of one, or rows picked out of a list. */
function answeredBy(e: ExprIR, answers: Answers): BoundedContextIR | undefined {
  switch (e.kind) {
    case "ref":
      return answers.get(e.name);
    case "paren":
      return answeredBy(e.inner, answers);
    case "member": {
      const ctx = answeredBy(e.receiver, answers);
      return ctx && entityIn(e.memberType, ctx) ? ctx : undefined;
    }
    case "method-call":
      return e.isCollectionOp ? answeredBy(e.receiver, answers) : undefined;
    case "ternary":
      return answeredBy(e.then, answers) ?? answeredBy(e.otherwise, answers);
    case "coalesce":
      return answeredBy(e.left, answers) ?? answeredBy(e.fallback, answers);
    case "match":
      return e.arms.map((a) => answeredBy(a.value, answers)).find((found) => found !== undefined);
    // No other expression hands on a value it was given.
    case "literal":
    case "this":
    case "id":
    case "call":
    case "action-ref":
    case "lambda":
    case "new":
    case "object":
    case "list":
    case "authz-filter":
    case "exists":
    case "unary":
    case "binary":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
      return undefined;
    default: {
      const unreachable: never = e;
      return unreachable;
    }
  }
}

/** Every binding of a body that holds an answer.  A body binds a name before it
 *  reads it, so one pass in source order finds each alias. */
function answersOf(
  stmts: readonly WorkflowStmtIR[],
  ctxByName: ReadonlyMap<string, BoundedContextIR>,
): Answers {
  const answers: Answers = new Map();
  const bind = (name: string | undefined, ctx: BoundedContextIR | undefined): void => {
    if (name !== undefined && ctx) answers.set(name, ctx);
  };
  for (const top of stmts)
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "send" && s.result) {
        const ctx = ctxByName.get(s.context);
        if (ctx && entityIn(s.result.type, ctx)) bind(s.result.name, ctx);
      }
      if (s.kind === "expr-let") bind(s.name, answeredBy(s.expr, answers));
      if (s.kind === "if-let" && s.op === "bound")
        bind(s.var, s.retrievalArgs[0] && answeredBy(s.retrievalArgs[0], answers));
      if (s.kind === "variant-match") {
        const ctx = answeredBy(s.subject, answers);
        for (const arm of s.arms) if (ctx && entityIn(arm.varType, ctx)) bind(arm.binding, ctx);
      }
    });
  return answers;
}

/** What a use of an answer asks for that a response record has not. */
type Misuse =
  | { slug: "member"; name: string; member: string }
  | { slug: "argument"; name: string; callee: string };

function misuses(e: ExprIR, answers: Answers, found: (m: Misuse) => void): void {
  if (e.kind === "member" || (e.kind === "method-call" && !e.isCollectionOp)) {
    const ctx = answeredBy(e.receiver, answers);
    const entity = ctx && entityIn(e.receiverType, ctx);
    if (entity && e.receiverType.kind !== "array") {
      const response = declaredResponseFor(ctx.payloads, entity);
      const carried =
        e.kind === "member" &&
        (e.member === "id" || response?.fields.some((f) => f.name === e.member));
      if (response && !carried) found({ slug: "member", name: entity.name, member: e.member });
    }
  }
  if (e.kind === "call" && (e.callKind === "domain-service" || e.callKind === "function"))
    for (const arg of e.args) {
      const ctx = answeredBy(arg, answers);
      const entity = ctx && arg.kind === "ref" ? entityIn(arg.type, ctx) : undefined;
      if (entity)
        found({
          slug: "argument",
          name: entity.name,
          callee:
            e.callKind === "domain-service" ? `${e.serviceRef.service}.${e.serviceRef.op}` : e.name,
        });
    }
  // A lambda of a collection operation takes a row of the list it runs over.
  const rows = e.kind === "method-call" ? answeredBy(e.receiver, answers) : undefined;
  walkExprChildren(e, {
    expr: (c) =>
      misuses(
        c,
        rows && c.kind === "lambda" ? new Map([...answers, [c.param, rows]]) : answers,
        found,
      ),
    stmt: (s) => walkStmtExprsDeep(s, (c) => misuses(c, answers, found)),
  });
}

export function validateSendAnswers(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const contexts = allContexts(loom);
  const ctxByName = new Map(contexts.map((c) => [c.name, c] as const));
  for (const ctx of contexts)
    eachContextBody(
      ctx,
      {
        expr: "an answer is read with the statements that bind it",
        stmts: "only a workflow or a handler sends",
        test: "a test calls the api",
      },
      (b) => {
        if (b.form !== "workflow") return;
        const answers = answersOf(b.stmts, ctxByName);
        if (answers.size === 0) return;
        const seen = new Set<string>();
        const report = (m: Misuse, origin: OriginRef | undefined): void => {
          const key = JSON.stringify(m);
          if (seen.has(key)) return;
          seen.add(key);
          diags.push({
            severity: "error",
            code: "loom.query-answer-misuse",
            message:
              m.slug === "member"
                ? diagMessage("loom.query-answer-misuse#member", { name: m.name, member: m.member })
                : diagMessage("loom.query-answer-misuse#argument", {
                    name: m.name,
                    callee: m.callee,
                  }),
            source: b.source,
            origin,
          });
        };
        for (const top of b.stmts)
          walkWorkflowStmtsDeep(top, (s) =>
            walkWorkflowStmtChildren(s, {
              expr: (e) =>
                misuses(e, answers, (m) => report(m, (s as { origin?: OriginRef }).origin)),
            }),
          );
        const answer = (b.decl as { returnValue?: ExprIR }).returnValue;
        if (answer)
          misuses(answer, answers, (m) => report(m, (b.decl as { origin?: OriginRef }).origin));
      },
    );
}
