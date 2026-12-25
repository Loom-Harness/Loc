// How a workflow route answers its result: the success value, an expected failure, a union arm.

import { groupOperand } from "../../../../generator/_expr/grouping.js";
import { refType, tsNamed } from "../../../../generator/_imports/ts.js";
import { tsRepoHandle } from "../../../../generator/_symbols/plan.js";
import { aggregateModule } from "../../../../generator/typescript/layout.js";
import { recordMembers } from "../../../../generator/typescript/record-wire.js";
import { renderModuleType } from "../../../../generator/typescript/render-module-expr.js";
import { T, T as TS } from "../../../../generator/typescript/ts-symbols.js";
import { isWorkflowSelfType } from "../../../../ir/plan/index.js";
import { isScalarVariant, variantTag } from "../../../../ir/stdlib/unions.js";
import type {
  BoundedContextIR,
  EnrichedBoundedContextIR,
  ExprIR,
  TypeIR,
  WorkflowIR,
} from "../../../../ir/types/loom-ir.js";
import {
  answersPerArm,
  type EntryResult,
  type EntryResultLeaf,
  entryErrorTags,
} from "../../../../ir/util/entry-result.js";
import { repositoryName } from "../../../../util/naming.js";
import {
  answered,
  answeredInTransaction,
  answersMasked,
  MASK_USER,
  refusalType,
} from "../handler-answer.js";
import { workflowStateType } from "../workflow-store-builder.js";

/** The TS test that the answered `workflowResult` is an `error` variant. */
export function entryErrorTest(er: EntryResult, v = "workflowResult"): string {
  return entryErrorTags(er)
    .map((t) => `${v}.type === ${JSON.stringify(t)}`)
    .join(" || ");
}

/** A payload / error variant's tagged answer: its fields beside `type`.  A
 *  bound union arm (`NotFound e => { fail e }`) already carries its own `type`,
 *  the same tag. */
export function taggedRecord(tag: string, rendered: string): string {
  return `{ ...${rendered}, type: ${JSON.stringify(tag)} }`;
}

/** An answered aggregate, read back after the body's saves: the saved row carries
 *  the version the save advanced to, which the in-memory one does not.  The id is
 *  re-branded: a bound union arm of an operation's result carries the aggregate's
 *  wire projection, whose id is a plain string. */
export function savedRow(aggregate: string, value: ExprIR, rendered: string, repo: string): string {
  const row = groupOperand(rendered, value, { parent: "postfix" });
  return `await ${repo}.getById(${T.Ids}.${aggregate}Id(String(${row}.id)))`;
}

/** One answered value, tagged with the declared variant it produces: a payload /
 *  error spreads its fields, any other value sits under `value` — a scalar, the
 *  saved row of an aggregate, or the workflow's own state. */
export function taggedEntryValue(
  leaf: EntryResultLeaf,
  rendered: string,
  repoVarByAgg: ReadonlyMap<string, string>,
): string {
  const tag = JSON.stringify(leaf.arm.tag);
  switch (leaf.arm.kind) {
    case "value":
      return `{ type: ${tag}, value: ${rendered} }`;
    case "payload":
    case "error":
      return taggedRecord(leaf.arm.tag, rendered);
    case "aggregate": {
      const repo = repoVarByAgg.get(leaf.arm.name) ?? tsRepoHandle(repositoryName(leaf.arm.name));
      return `{ type: ${tag}, value: ${savedRow(leaf.arm.name, leaf.value, rendered, repo)} }`;
    }
    case "workflow":
      return `{ type: ${tag}, value: state }`;
  }
}

/** The TypeScript type of a workflow's result before it is serialized. */
export function workflowResultTs(
  wf: WorkflowIR,
  t: TypeIR,
  er: EntryResult | undefined,
  ctx: BoundedContextIR,
): string {
  const self = workflowStateType(wf);
  if (!er) return isWorkflowSelfType(wf, t) ? self : renderModuleType(t);
  const variants = t.kind === "union" ? t.variants : [];
  const successes = er.arms.flatMap((arm) => {
    const type = `type: ${JSON.stringify(arm.tag)}`;
    switch (arm.kind) {
      case "payload": {
        const fields = ctx.payloads.find((p) => p.name === arm.name)?.fields ?? [];
        return [`{ ${[type, ...recordMembers(fields, ctx)].join("; ")} }`];
      }
      case "value":
      case "aggregate":
      case "workflow": {
        const v = variants.find((x) => variantTag(x) === arm.tag)!;
        const value =
          arm.kind === "workflow"
            ? self
            : arm.kind === "aggregate"
              ? refType(tsNamed(aggregateModule(arm.name), arm.name))
              : renderModuleType(v);
        return [`{ ${type}; value: ${value} }`];
      }
      default:
        // A failure arm is the refusal, joined below.
        return [];
    }
  });
  return [...successes, refusalType(er, ctx)].join(" | ");
}

/** The serialized answer of `workflowResult`, its refusals answered already, and
 *  the lines it needs ahead of it. */
export function serializedResult(
  t: TypeIR,
  name: string,
  ctx: EnrichedBoundedContextIR,
  /** The context that declares the workflow. */
  home: string,
): { pre: string[]; value: string } {
  const masked = answersMasked(t, ctx);
  return {
    pre: masked ? [`    const ${MASK_USER} = ${TS.requireCurrentUser}();`] : [],
    value: answered(t, "workflowResult", ctx, { name, on: "request" }, home).value,
  };
}

/** The same, serialized in the start's transaction where the answer is recorded, or
 *  undefined where it is not. */
export function serializedInTransaction(
  t: TypeIR,
  name: string,
  er: EntryResult | undefined,
  ctx: EnrichedBoundedContextIR,
  home: string,
): ReturnType<typeof answeredInTransaction> {
  const own = answeredInTransaction(
    t,
    "workflowResult",
    ctx,
    name,
    er ? entryErrorTags(er) : [],
    home,
  );
  if (!own) return undefined;
  const mask = answersMasked(t, ctx) ? [`const ${MASK_USER} = ${TS.requireCurrentUser}();`] : [];
  return { ...own, before: [...mask, ...own.before] };
}

/** Answer an expected-failure result's leaves, each through `answer`, which
 *  assigns, returns or throws what it is given: the tail
 *  value, or a re-dispatch on the terminal `match`'s subject whose arms bind
 *  as the statement `match`'s did and answer that arm's value.  A `notFound`
 *  arm has no value (it answered already), so it has no case. */
export function entryResultLines(
  er: EntryResult,
  render: (e: ExprIR) => string,
  ind: string,
  answer: (leaf: EntryResultLeaf, rendered: string, pad: string) => string[],
  /** The variants of `subject` an enclosing `match` answered already. */
  taken: { readonly subject: string; readonly tags: ReadonlySet<string> } = {
    subject: "",
    tags: new Set(),
  },
): string[] {
  const assign = (leaf: EntryResultLeaf, pad: string, rest = taken): string[] =>
    leaf.nested
      ? entryResultLines(leaf.nested, render, pad, answer, rest)
      : answer(leaf, render(leaf.value), pad);
  /** The `break` after a leaf's lines, unless they leave the function. */
  const breaks = (lines: string[], pad: string): string[] =>
    /^\s*(return|throw)\b/.test(lines.at(-1) ?? "") ? lines : [...lines, `${pad}break;`];
  const m = er.match;
  if (answersPerArm(er)) {
    // A predicate `match`: the first true condition answers its own variant.
    return er.leaves.flatMap((leaf, i) => {
      const head = leaf.cond
        ? `${ind}${i === 0 ? "" : "} else "}if (${render(leaf.cond)}) {`
        : `${ind}} else {`;
      return [
        head,
        ...assign(leaf, `${ind}  `),
        ...(i === er.leaves.length - 1 ? [`${ind}}`] : []),
      ];
    });
  }
  if (!m?.subject) return er.leaves.flatMap((l) => assign(l, ind));
  const subject = render(m.subject);
  const out: string[] = [];
  if (m.subjectShape === "absence") {
    const present = er.leaves.find(
      (l) => l.subjectArm && l.subjectArm.varType.kind !== "none" && !l.subjectArm.isError,
    );
    const absent = er.leaves.find((l) => l !== present);
    out.push(`${ind}if (${subject} != null) {`);
    if (present) out.push(...assign(present, `${ind}  `));
    if (absent) out.push(`${ind}} else {`, ...assign(absent, `${ind}  `));
    out.push(`${ind}}`);
    return out;
  }
  const answered = taken.subject === subject ? taken.tags : new Set<string>();
  const arms = er.leaves.flatMap((l) => (l.subjectArm ? [variantTag(l.subjectArm.varType)] : []));
  const rest = { subject, tags: new Set([...answered, ...arms]) };
  out.push(`${ind}switch (${subject}.type) {`);
  for (const leaf of er.leaves) {
    const arm = leaf.subjectArm;
    if (arm && answered.has(variantTag(arm.varType))) continue;
    if (!arm) {
      out.push(
        `${ind}  default: {`,
        ...breaks(assign(leaf, `${ind}    `, rest), `${ind}    `),
        `${ind}  }`,
      );
      continue;
    }
    const scalar = isScalarVariant(arm.varType);
    out.push(
      `${ind}  case ${JSON.stringify(variantTag(arm.varType))}: {`,
      ...(arm.binding
        ? [`${ind}    const ${arm.binding} = ${scalar ? `${subject}.value` : subject};`]
        : []),
      ...breaks(assign(leaf, `${ind}    `), `${ind}    `),
      `${ind}  }`,
    );
  }
  out.push(`${ind}}`);
  return out;
}
