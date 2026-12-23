// What each routed body answers that its caller may not read.
//
// A response serializer redacts an aggregate or a contained part it is handed.
// It cannot redact a value already computed from one: a handler that answers
// `p.cost`, in a record it builds or on its own, answers it in clear, and so
// does one that answers `p.cost > 100`.  Such an answer is allowed only where
// the caller is held to the mask first (`requires`, or a branch on the mask),
// or where the field is `exposed`.
//
// Whether a call is refused, and with which declared error, may depend on a
// masked value; nothing else in an answer may.
//
// How a value carries a mask is the label flow's (`src/ir/enrich/mask-flow.ts`);
// this module names the bodies that answer a caller.

import {
  type AnswerFlow,
  type BodyScope,
  type Label,
  labelOf,
  operationAnswer,
  workflowAnswer,
} from "../enrich/mask-flow.js";
import type { AggregateIR, BoundedContextIR, EntityPartIR } from "../types/loom-ir.js";
import { type Body, type BodyKind, eachContextBody } from "../util/bodies.js";

/** One masked value that leaves in an answer. */
export interface MaskedAnswer {
  /** The handler, `create` or `<Agg>.<operation>` that answers. */
  unit: string;
  /** `<Entity>.<member>` of the masked field it was computed from. */
  via: string;
  exit: keyof AnswerFlow;
}

type Entity = AggregateIR | EntityPartIR;

const NONE: Label = new Map();

/** The names a routed body of `ctx` resolves against. */
function bodyScope(ctx: BoundedContextIR): BodyScope {
  const entities = new Map<string, Entity>(
    ctx.aggregates.flatMap((a) => [a, ...a.parts].map((e) => [e.name, e] as const)),
  );
  const errors = new Set(ctx.payloads.filter((p) => p.kind === "error").map((p) => p.name));
  const known = new Map<string, Label>();
  const scope: BodyScope = {
    memberLabel(owner, member) {
      const entity = owner === undefined ? undefined : entities.get(owner);
      if (!entity) return NONE;
      const key = `${entity.name}.${member}`;
      const seen = known.get(key);
      if (seen) return seen;
      // A `derived` that reaches itself adds nothing the first visit misses.
      known.set(key, NONE);
      const field = entity.fields.find((f) => f.name === member);
      const derived = entity.derived.find((d) => d.name === member);
      const label = field
        ? new Map(field.maskUnless && !field.exposed ? [[key, field.maskUnless]] : [])
        : labelOf(derived?.expr, {
            memberLabel: (o, m) => scope.memberLabel(o ?? entity.name, m),
            functionOf: (o, n) => scope.functionOf(o ?? entity.name, n),
          });
      known.set(key, label);
      return label;
    },
    functionOf: (owner, name) =>
      owner === undefined ? undefined : entities.get(owner)?.functions.find((f) => f.name === name),
    operationOf: (owner, name) => {
      const agg = ctx.aggregates.find((a) => a.name === owner);
      return [...(agg?.operations ?? []), ...(agg?.destroys ?? [])].find((o) => o.name === name);
    },
    serviceOf: (service, op) =>
      ctx.domainServices?.find((s) => s.name === service)?.operations.find((o) => o.name === op),
    workflowFunctionOf: (workflow, name) =>
      ctx.workflows.find((w) => w.name === workflow)?.functions?.find((f) => f.name === name),
    contentOf(owner) {
      const agg = ctx.aggregates.find((a) => a.name === owner);
      const part = entities.get(owner);
      const inside: readonly Entity[] = agg ? [agg, ...agg.parts] : part ? [part] : [];
      return new Map(
        inside.flatMap((e) =>
          e.fields.flatMap((f) => [...scope.memberLabel(e.name, f.name)] as const),
        ),
      );
    },
    isError: (tag) => errors.has(tag),
  };
  return scope;
}

/** Why a body of each kind answers no caller itself, or `answers` when it
 *  does.  Total over the kinds, so a new kind of body says which it is. */
const READ_BY_OTHERS = "its value reaches a caller through the body that reads it";
const ROW_OR_NOTHING = "answers the row's response, which redacts, or nothing";
const NO_CALLER = "runs with no caller to answer";
const GATE = "decides whether a call is refused, not what it answers";
const READ_PREDICATE = "a read it shapes inherits the mask as a gate (`mask-taint.ts`)";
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
  "workflow-reactor": { not: NO_CALLER },
  "projection-fold": { not: NO_CALLER },
  seed: { not: NO_CALLER },
  backfill: { not: NO_CALLER },
  "projection-fill": { not: NO_CALLER },
  test: { not: NO_CALLER },
  "e2e-test": { not: NO_CALLER },
  stamp: { not: "writes a field; answers nothing" },
  "domain-service": { not: READ_BY_OTHERS },
  function: { not: READ_BY_OTHERS },
  derived: { not: READ_BY_OTHERS },
  "field-default": { not: READ_BY_OTHERS },
  "param-default": { not: READ_BY_OTHERS },
  correlation: { not: "addresses an instance; answers nothing" },
  invariant: { not: GATE },
  "operation-gate": { not: GATE },
  "save-precondition": { not: GATE },
  "observer-guard": { not: GATE },
  "find-gate": { not: GATE },
  "projection-gate": { not: GATE },
  "workflow-read-gate": { not: GATE },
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
      if (owner === undefined || op.visibility !== "public" || op.extern) return undefined;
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
export function maskedAnswers(ctx: BoundedContextIR): MaskedAnswer[] {
  const scope = bodyScope(ctx);
  const out: MaskedAnswer[] = [];
  eachContextBody(ctx, EXCEPT, (b) => {
    const answer = answerOf(b, scope);
    if (!answer) return;
    for (const exit of ["result", "echoed"] as const) {
      for (const via of answer.flow[exit].keys()) out.push({ unit: answer.unit, via, exit });
    }
  });
  return out;
}
