// What each routed body answers that its caller may not read.
//
// A response serializer redacts an aggregate or a contained part it is handed.
// It cannot redact a value already computed from one: a handler that answers
// `p.cost`, in a record it builds or on its own, answers it in clear, and so
// does one that answers `p.cost > 100`.  Such an answer is allowed only where
// the caller is held to the mask first (`requires`, or a branch on the mask),
// or where the value is written `exposed(…)`.
//
// Whether a call is refused, and with which declared error, is judged apart from
// what it answers (`mask-refusals.ts`).
//
// How a value carries a mask is the label flow's (`src/ir/enrich/mask-flow.ts`);
// this module names the bodies that answer a caller.

import {
  type AnswerFlow,
  type BodyScope,
  type HiddenMember,
  operationAnswer,
  revealsToNobody,
  workflowAnswer,
} from "../enrich/mask-flow.js";
import type { BoundedContextIR } from "../types/loom-ir.js";
import { type Body, type BodyKind, eachContextBody } from "../util/bodies.js";
import type { ClaimReading } from "../util/row-scope.js";
import { maskScope } from "./mask-scope.js";

/** One masked value that leaves in an answer. */
export interface MaskedAnswer {
  /** The handler, `create` or `<Agg>.<operation>` that answers. */
  unit: string;
  /** `<Entity>.<member>` of the masked field it was computed from. */
  via: string;
  /** The same field, its owner and its name apart. */
  from: HiddenMember;
  exit: keyof AnswerFlow;
  /** The field is a `secret`: no caller may read it, whatever it requires. */
  secret: boolean;
}

/** Why a body of each kind answers no caller itself, or `answers` when it
 *  does.  Total over the kinds, so a new kind of body says which it is. */
const READ_BY_OTHERS = "its value reaches a caller through the body that reads it";
const ROW_OR_NOTHING = "answers the row's response, which redacts, or nothing";
const NO_CALLER = "runs with no caller to answer";
const GATE = "decides whether a call is refused, not what it answers";
const READ_PREDICATE = "a read it shapes inherits the mask as a gate (`mask-gates.ts`)";
const BROWSER = "the browser holds only responses already redacted";
const PRINCIPAL_ONLY = "reads only the caller's own claims";
const WITH_STATEMENTS = "read with the statements of the same entry point";

const ANSWERS: Record<BodyKind, "answers" | { not: string }> = {
  operation: "answers",
  "command-handler": "answers",
  "query-handler": "answers",
  "workflow-create": "answers",
  "handler-answer": { not: WITH_STATEMENTS },
  "create-answer": { not: WITH_STATEMENTS },
  "workflow-primary": { not: "the primary create's body, listed again" },
  create: { not: ROW_OR_NOTHING },
  destroy: { not: ROW_OR_NOTHING },
  applier: { not: NO_CALLER },
  observer: { not: NO_CALLER },
  "read-observer": { not: "records what an answer serves; answers nothing itself" },
  "workflow-reactor": { not: NO_CALLER },
  "projection-fold": { not: NO_CALLER },
  seed: { not: NO_CALLER },
  backfill: { not: NO_CALLER },
  "projection-fill": { not: NO_CALLER },
  test: { not: NO_CALLER },
  "e2e-test": { not: NO_CALLER },
  stamp: { not: "writes a field; answers nothing" },
  "domain-service": { not: READ_BY_OTHERS },
  "part-operation": { not: READ_BY_OTHERS },
  function: { not: READ_BY_OTHERS },
  derived: { not: READ_BY_OTHERS },
  "field-default": { not: READ_BY_OTHERS },
  "param-default": { not: READ_BY_OTHERS },
  correlation: { not: "addresses an instance; answers nothing" },
  invariant: { not: GATE },
  "operation-gate": { not: GATE },
  "save-precondition": { not: GATE },
  "observer-guard": { not: GATE },
  "read-observer-guard": { not: "decides whether a served row is recorded, not what is answered" },
  "find-gate": { not: GATE },
  "projection-gate": { not: GATE },
  "workflow-read-gate": { not: GATE },
  "rate-limit-key": { not: GATE },
  "policy-gate": { not: GATE },
  "policy-condition": { not: GATE },
  "policy-row": { not: GATE },
  "write-scope": { not: GATE },
  "field-mask": { not: PRINCIPAL_ONLY },
  "context-filter": { not: READ_PREDICATE },
  "find-filter": { not: READ_PREDICATE },
  criterion: { not: READ_PREDICATE },
  "criterion-argument": { not: READ_PREDICATE },
  "retrieval-filter": { not: READ_PREDICATE },
  "projection-filter": { not: "read with the projection's source (`projection-mask-reads.ts`)" },
  "projection-shape": { not: "read with the projection's source (`projection-mask-reads.ts`)" },
  "page-body": { not: BROWSER },
  "page-title": { not: BROWSER },
  "page-gate": { not: BROWSER },
  "menu-meta": { not: BROWSER },
  "state-init": { not: BROWSER },
  "component-body": { not: BROWSER },
  action: { not: BROWSER },
  frame: { not: BROWSER },
  notification: { not: BROWSER },
  "read-model-notice": { not: BROWSER },
};

const EXCEPT = Object.fromEntries(
  Object.entries(ANSWERS).flatMap(([kind, a]) => (a === "answers" ? [] : [[kind, a.not]])),
);

function answerOf(b: Body, scope: BodyScope): { unit: string; flow: AnswerFlow } | undefined {
  switch (b.kind) {
    case "operation": {
      const op = b.decl;
      const owner = b.aggregate?.name;
      // A private operation answers its caller's body, an extern one is
      // hand-written.
      if (owner === undefined || op.visibility === "private" || op.extern) return undefined;
      return { unit: `${owner}.${op.name}`, flow: operationAnswer(op, owner, scope) };
    }
    case "command-handler":
    case "query-handler":
      return b.decl.extern ? undefined : { unit: b.decl.name, flow: workflowAnswer(b.decl, scope) };
    case "workflow-create": {
      const workflow = b.workflow?.name ?? "";
      const unit = b.decl.name ? `${workflow}.${b.decl.name}` : workflow;
      return { unit, flow: workflowAnswer(b.decl, scope) };
    }
    default:
      return undefined;
  }
}

/** Every masked value a routed body of `ctx` answers in clear, once per body,
 *  exit and field. */
export function maskedAnswers(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  claims: ClaimReading,
): MaskedAnswer[] {
  return labelledAnswers(ctx, maskScope(ctx, contexts, { claims }));
}

/** Every value `scope` labels that a routed body of `ctx` answers as a value of
 *  its own, apart from the row it stands in.  A row the body answers whole is
 *  its serializer's and is not listed. */
export function labelledAnswers(ctx: BoundedContextIR, scope: BodyScope): MaskedAnswer[] {
  const out: MaskedAnswer[] = [];
  eachContextBody(ctx, EXCEPT, (b) => {
    const answer = answerOf(b, scope);
    if (!answer) return;
    for (const exit of ["result", "echoed"] as const) {
      for (const [via, from] of answer.flow[exit]) {
        out.push({ unit: answer.unit, via, from, exit, secret: revealsToNobody(from.unless) });
      }
    }
  });
  return out;
}

/** One served `derived` computed from a field nobody is shown. */
export interface SecretDerived {
  owner: string;
  derived: string;
  /** `<Entity>.<member>` of the field. */
  via: string;
}

/** Every `derived` of `ctx` a read serves that was computed from a `secret`.
 *  A masked one is redacted with its mask; nobody would ever see this one, so
 *  it is a mistake or a leak.  An aggregate and a part serve what their
 *  response record names, a value object every one it declares. */
export function servedSecretDerived(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): SecretDerived[] {
  return servedDerivedFrom(ctx, maskScope(ctx, contexts));
}

/** Every `derived` a read serves that was computed from a field `scope` hides
 *  from everybody. */
export function servedDerivedFrom(ctx: BoundedContextIR, scope: BodyScope): SecretDerived[] {
  const entities = ctx.aggregates.flatMap((a) => [a, ...a.parts]);
  const served = [
    ...entities.map((e) => ({
      name: e.name,
      derived: e.derived.filter((d) =>
        ctx.payloads.some(
          (p) =>
            p.kind === "response" &&
            p.name === `${e.name}Response` &&
            p.fields.some((f) => f.name === d.name),
        ),
      ),
    })),
    ...ctx.valueObjects,
  ];
  return served.flatMap((owner) =>
    owner.derived.flatMap((d) =>
      [...scope.memberLabel(owner.name, d.name)]
        .filter(([, m]) => revealsToNobody(m.unless))
        .map(([via]) => ({ owner: owner.name, derived: d.name, via })),
    ),
  );
}
