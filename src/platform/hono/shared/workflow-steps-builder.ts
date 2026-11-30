import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { STEP_PROBLEM_MEMBER, type WorkflowStep } from "../../../ir/plan/workflow-steps.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type {
  ExprIR,
  FieldIR,
  PayloadIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";

// ---------------------------------------------------------------------------
// Workflow `send` and `step` → Hono.
//
// Every decision comes from the plan (`workflowSteps`: a step's mode and
// compensation; `sendPrincipal`: whose `currentUser` the dispatch is given):
//
//   own-commit  the unit runs on a handle no transaction of this body holds.  A
//               lone send is the record's `dispatch<Record>`, which opens and
//               commits its own transaction and announces its events after it.
//               A `step` block opens ONE transaction at `{` and commits it at
//               `}`; each send inside dispatches on that transaction handle
//               with a buffering dispatcher, so the handler's own commit only
//               releases a savepoint and its events go out once the block has
//               committed.
//   joins       the send / block dispatches on the handle and dispatcher the
//               enclosing scope runs on: nothing commits here.
//
// `undo { … }` is a closure pushed on the body's undo stack once its own-commit
// step has committed; the body runs the stack newest first when something
// after it fails.  Its sends run as one transaction of their own.
// ---------------------------------------------------------------------------

export { STEP_PROBLEM_MEMBER };

/** The record a send dispatches to: its declared fields and whether its
 *  `dispatch<Record>` takes the caller's user. */
export interface SentRecord {
  /** The dispatch module (`~/http/<context>-dispatch`) and its function. */
  readonly module: string;
  readonly fn: string;
  readonly usesUser: boolean;
  readonly fields: readonly FieldIR[];
  /** The TypeScript type of the handler's declared result, with each payload
   *  and error record spelled as its fields (node declares no type for them). */
  readonly resultTs?: string;
}

/** `t` as a TypeScript type in which a `payload` / `error` record is its own
 *  fields, inline: the dispatch answers the record as a plain tagged object. */
export function structuralResultTs(t: TypeIR, records: readonly PayloadIR[]): string {
  const own = (v: TypeIR): string | undefined => {
    if (v.kind !== "entity") return undefined;
    const rec = records.find((r) => r.name === v.name && !r.variants);
    return rec
      ? `{ ${rec.fields.map((f) => `${f.name}: ${structuralResultTs(f.type, records)}`).join("; ")} }`
      : undefined;
  };
  if (t.kind === "union")
    return `(${t.variants
      .map((v) => {
        const tag = JSON.stringify(variantTag(v));
        if (v.kind === "none") return `{ type: "none" }`;
        const inline = own(v);
        if (inline) return `({ type: ${tag} } & ${inline})`;
        if (v.kind === "entity" || v.kind === "valueobject")
          return `({ type: ${tag} } & ${renderTsType(v)})`;
        return `{ type: ${tag}; value: ${renderTsType(v)} }`;
      })
      .join(" | ")})`;
  return own(t) ?? renderTsType(t);
}

/** A handle and the dispatcher that buffers or delivers its events. */
export interface RunScope {
  readonly handle: string;
  readonly events: string;
}

export interface StepRendering {
  readonly workflow: string;
  /** The step plan of the body being rendered, by statement. */
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  /** The handle and dispatcher the body itself runs on. */
  readonly body: RunScope;
  /** The handle and dispatcher an own-commit unit runs on: not a transaction
   *  of this body. */
  readonly fresh: RunScope;
  readonly usingMikro: boolean;
  /** The body's undo stack variable. */
  readonly undoStack: string;
  /** `<context>.<record>` → the record's dispatch entry. */
  readonly records: ReadonlyMap<string, SentRecord>;
}

/** Module-level helpers `runStep` / `runUndos` / `StepFailedError`. */
export function stepHelperLines(): string[] {
  const failed = (step: string, error: string) =>
    renderHonoStoreLogCall("stepFailed", `workflow, step: ${step}, error: ${error}`);
  return [
    `/** A failure inside a workflow step: the failure itself, and the step it happened in. */`,
    `class StepFailedError extends Error {`,
    `  readonly step: string;`,
    `  readonly failure: unknown;`,
    `  constructor(step: string, failure: unknown) {`,
    `    super(failure instanceof Error ? failure.message : String(failure));`,
    `    this.step = step;`,
    `    this.failure = failure;`,
    `  }`,
    `}`,
    ``,
    `/** Run one step.  A step that commits on its own logs \`step_committed\`; a failure is`,
    ` *  logged and rethrown; a failure inside a named step block carries the name of the block. */`,
    `async function runStep<T>(workflow: string, step: string, commits: boolean, named: boolean, run: () => Promise<T>): Promise<T> {`,
    `  try {`,
    `    const result = await run();`,
    `    if (commits) ${renderHonoStoreLogCall("stepCommitted", "workflow, step")}`,
    `    return result;`,
    `  } catch (err) {`,
    `    ${failed("step", "err instanceof Error ? err.message : String(err)")}`,
    `    throw named && !(err instanceof StepFailedError) ? new StepFailedError(step, err) : err;`,
    `  }`,
    `}`,
    ``,
    `/** Run the undos of the committed steps, newest first; one that fails is logged and the rest still run. */`,
    `async function runUndos(workflow: string, undos: { step: string; run: () => Promise<void> }[]): Promise<void> {`,
    `  for (const undo of undos.splice(0).reverse()) {`,
    `    try {`,
    `      await undo.run();`,
    `    } catch (err) {`,
    `      ${failed("undo.step", "err instanceof Error ? err.message : String(err)")}`,
    `    }`,
    `  }`,
    `}`,
  ];
}

/** The `send` and `step` leaves of the Hono workflow statement target. */
export function honoStepLeaves(
  cx: StepRendering,
  renderArg: (e: ExprIR) => string,
): Required<Pick<WorkflowStmtTarget, "send" | "step">> {
  const scopes: RunScope[] = [cx.body];
  const hoisted = new Set<string>();
  let seq = 0;
  const current = (): RunScope => scopes[scopes.length - 1]!;
  const txMethod = cx.usingMikro ? "transactional" : "transaction";
  const wf = JSON.stringify(cx.workflow);

  /** The record literal a send builds: its given fields, the declared
   *  default of an omitted one, `null` for an omitted optional one. */
  const recordLiteral = (st: Extract<WorkflowStmtIR, { kind: "send" }>, sent: SentRecord) => {
    const given = new Map(st.fields.map((f) => [f.name, f.value]));
    const parts = sent.fields.flatMap((f) => {
      const v = given.get(f.name);
      if (v) return [`${f.name}: ${renderArg(v)}`];
      if (f.default) return [`${f.name}: ${renderArg(f.default)}`];
      return f.optional || f.type.kind === "optional" ? [`${f.name}: null`] : [];
    });
    return `{ ${parts.join(", ")} }`;
  };

  /** `let` a block's sends bind, hoisted so the statements after the block
   *  (and an `undo` closure) see them. */
  const hoistLets = (body: readonly WorkflowStmtIR[], indent: string): string[] =>
    body.flatMap((s) => {
      if (s.kind !== "send" || !s.result) return [];
      const name = DOMAIN_NAMES.ts.binding(s.result.name);
      hoisted.add(name);
      const resultTs = cx.records.get(`${s.context}.${s.record}`)?.resultTs;
      return [`${indent}let ${name}!: ${resultTs ?? renderTsType(s.result.type)};`];
    });

  /** One transaction on `fresh`: `inner` runs against `{tx, events}`. */
  const ownTransaction = (
    indent: string,
    tag: string,
    inner: (at: string) => string[],
    scopeFor: (s: RunScope) => void,
  ): string[] => {
    const tx = `__${tag}Tx${seq}`;
    const ev = `__${tag}Events${seq}`;
    scopeFor({ handle: tx, events: ev });
    const lines = [
      `${indent}const ${ev} = deferredDispatcher(${cx.fresh.events});`,
      `${indent}await ${cx.fresh.handle}.${txMethod}(async (${tx}) => {`,
      ...inner(`${indent}  `),
      `${indent}});`,
      `${indent}await ${ev}.flush();`,
    ];
    scopes.pop();
    return lines;
  };

  return {
    send: (st, indent) => {
      const sent = cx.records.get(`${st.context}.${st.record}`);
      if (!sent) {
        throw new Error(
          `workflow send of ${st.context}.${st.record}: the record has no dispatch entry (its one catcher is a workflow create or a paged handler)`,
        );
      }
      const step = cx.plan.get(st);
      const unit = step?.mode === "own-commit" ? cx.fresh : current();
      const dispatch = ref(tsNamed(sent.module, sent.fn));
      const user = sent.usesUser ? ", currentUser" : "";
      const call = `${dispatch}(${unit.handle}, ${unit.events}, ${recordLiteral(st, sent)}${user})`;
      // A send outside a block is a step of its own, named after its record.
      const run = step
        ? `await runStep(${wf}, ${JSON.stringify(step.name)}, ${step.mode === "own-commit"}, false, () => ${call})`
        : `await ${call}`;
      if (!st.result) return [`${indent}${run};`];
      const name = DOMAIN_NAMES.ts.binding(st.result.name);
      const value = `(${run}) as unknown as ${sent.resultTs ?? renderTsType(st.result.type)}`;
      return [
        hoisted.has(name) ? `${indent}${name} = ${value};` : `${indent}const ${name} = ${value};`,
      ];
    },

    step: (st, indent, render) => {
      const step = cx.plan.get(st);
      if (!step) throw new Error(`workflow step '${st.name}' has no entry in the step plan`);
      const name = JSON.stringify(st.name);
      const own = step.mode === "own-commit";
      seq += 1;
      const inner = `${indent}  `;
      const out = hoistLets(st.body, indent);
      if (own) {
        out.push(
          `${indent}await runStep(${wf}, ${name}, true, true, async () => {`,
          ...ownTransaction(
            inner,
            "step",
            (at) => render(st.body, at),
            (s) => scopes.push(s),
          ),
          `${indent}});`,
        );
        if (step.compensation === "undo" && st.compensation.kind === "undo") {
          const undo = st.compensation.body;
          seq += 1;
          out.push(
            `${indent}${cx.undoStack}.push({ step: ${name}, run: async () => {`,
            ...ownTransaction(
              inner,
              "undo",
              (at) => render(undo, at),
              (s) => scopes.push(s),
            ),
            `${indent}} });`,
          );
        }
        return out;
      }
      out.push(
        `${indent}await runStep(${wf}, ${name}, false, true, async () => {`,
        ...render(st.body, inner),
        `${indent}});`,
      );
      return out;
    },
  };
}
