import { type WorkflowStep, workflowSteps } from "../../../ir/plan/workflow-steps.js";
import type { ExprIR, FieldIR, WorkflowIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import type { WorkflowStmtTarget } from "../../_workflow/stmt-target.js";
import { configPkg } from "../layout.js";

// ---------------------------------------------------------------------------
// Workflow `send` and `step` -> Spring.
//
// Every decision comes from the plan (`workflowSteps`: a step's mode and
// compensation; `sendPrincipal`: whose `currentUser` the dispatch is given):
//
//   own-commit  the unit runs in a transaction no transaction of this body
//               holds.  A lone send opens a `REQUIRES_NEW` transaction around
//               the record's handler, which joins it and commits with it; the
//               handler's events reach their `AFTER_COMMIT` listeners then.  A
//               `step` block opens ONE such transaction at `{` and commits it
//               at `}`; every sent handler inside joins it, so the block's
//               events go out once it has committed and a failure rolls the
//               whole block back.
//   joins       the send / block dispatches inside the transaction the
//               enclosing scope holds: nothing commits here.  A sent handler
//               that answers an expected failure rolls back to a savepoint it
//               took on entry (`TxSavepoint`), so it undoes its own work only.
//
// `undo { … }` is a closure pushed on the body's undo list once its own-commit
// step has committed; the body runs the list newest first when something
// after it fails.  Its sends run in one transaction of their own.
// ---------------------------------------------------------------------------

/** The generated helper bean's simple name and the field a body injects it as. */
export const STEPS_CLASS = "WorkflowSteps";
export const STEPS_FIELD = "steps";
/** The body's list of undo closures. */
export const UNDO_LIST = "__undos";
/** The request attribute a failed named step's name rides to the problem answer. */
export const STEP_REQUEST_ATTRIBUTE = "workflow.failedStep";
/** The undo of a committed step: its name and the closure that undoes it. */
export const UNDO_ENTRY = "java.util.Map.Entry<String, Runnable>";

/** The record a send constructs and the bus that runs its handler. */
export interface SentRecordJava {
  /** The request record's class (`<Record>`, in the handlers' package). */
  readonly record: string;
  /** The record's components, in constructor order. */
  readonly fields: readonly FieldIR[];
  /** The context's bus bean class and the field a body injects it as. */
  readonly bus: string;
  readonly busField: string;
  /** The Java type the handler answers (`void` for none). */
  readonly result: string;
}

/** Resolves `<context>.<record>` to the request the record's handler takes;
 *  undefined when the record has no request record (a workflow `create`, or a
 *  `paged` handler). */
export type SentRecordResolver = (context: string, record: string) => SentRecordJava | undefined;

export interface JavaStepRendering {
  readonly workflow: string;
  /** The step plan of the body being rendered, by statement. */
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  readonly records: SentRecordResolver;
}

/** The bodies of a workflow that run statements: the command `create`, the
 *  event-started `create`s and the `on` reactors. */
export function workflowBodies(wf: WorkflowIR): (readonly WorkflowStmtIR[])[] {
  return [
    wf.statements,
    ...(wf.creates ?? []).map((c) => c.statements),
    ...(wf.subscriptions ?? []).map((o) => o.statements),
  ];
}

/** True when some workflow of `contexts` holds a workflow `send` or a `step`
 *  block (`anyStep`: a `step` block only). */
export function contextsHoldSteps(
  contexts: readonly { readonly workflows: readonly WorkflowIR[] }[],
  anyStep = false,
): boolean {
  let found = false;
  for (const ctx of contexts)
    for (const wf of ctx.workflows)
      for (const body of workflowBodies(wf))
        for (const st of body)
          walkWorkflowStmtsDeep(st, (n) => {
            if (n.kind === "step" || (!anyStep && n.kind === "send")) found = true;
          });
  return found;
}

/** True when a body holds a workflow `send` or a `step` block. */
export function hasSendOrStep(statements: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send" || n.kind === "step") found = true;
    });
  return found;
}

/** The step plan of one body, and what its rendering needs injected. */
export interface BodySteps {
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  /** Some committed step carries `undo { … }`. */
  readonly hasUndo: boolean;
  /** The records its sends dispatch, as `<context>.<record>`. */
  readonly sent: readonly { readonly context: string; readonly record: string }[];
}

/** The plan of `statements`; undefined when the body holds no send or step.
 *  `holdsTransaction` is the body's own transaction (every step then joins it). */
export function bodySteps(
  wf: WorkflowIR,
  statements: readonly WorkflowStmtIR[],
  holdsTransaction: boolean,
): BodySteps | undefined {
  if (!hasSendOrStep(statements)) return undefined;
  const steps = workflowSteps(statements, holdsTransaction, wf.stateFields.length > 0);
  const sent: { context: string; record: string }[] = [];
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send") sent.push({ context: n.context, record: n.record });
    });
  return {
    plan: new Map(steps.map((s) => [s.stmt, s])),
    hasUndo: steps.some((s) => s.mode === "own-commit" && s.compensation === "undo"),
    sent,
  };
}

/** The injected beans a body's steps need: the helper and one bus per sent
 *  context, in first-use order. */
export function stepDependencies(
  steps: readonly BodySteps[],
  records: SentRecordResolver,
): { field: string; type: string }[] {
  if (steps.length === 0) return [];
  const out = new Map<string, string>([[STEPS_FIELD, STEPS_CLASS]]);
  for (const s of steps)
    for (const { context, record } of s.sent) {
      const sent = records(context, record);
      if (sent) out.set(sent.busField, sent.bus);
    }
  return [...out].map(([field, type]) => ({ field, type }));
}

/** `config/WorkflowSteps.java`: the transaction frames of a step, its log
 *  lines, and the undo runner. */
export function renderJavaWorkflowSteps(basePkg: string): string {
  const failed = (step: string) =>
    `CatalogLog.event(${javaLogEvent("stepFailed")}, "workflow", workflow, "step", ${step}, "error", String.valueOf(err.getMessage()));`;
  return lines(
    `package ${configPkg(basePkg)};`,
    ``,
    `import java.util.List;`,
    `import org.springframework.stereotype.Component;`,
    `import org.springframework.transaction.PlatformTransactionManager;`,
    ``,
    `/** The transaction frames of a workflow step, its log lines and the undo runner. */`,
    `@Component`,
    `public class ${STEPS_CLASS} {`,
    `    private final PlatformTransactionManager txManager;`,
    ``,
    `    public ${STEPS_CLASS}(PlatformTransactionManager txManager) {`,
    `        this.txManager = txManager;`,
    `    }`,
    ``,
    `    /** Opens a transaction of its own, whatever transaction surrounds the caller. */`,
    `    public org.springframework.transaction.TransactionStatus begin() {`,
    `        return txManager.getTransaction(new org.springframework.transaction.support.DefaultTransactionDefinition(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW));`,
    `    }`,
    ``,
    `    public void commit(org.springframework.transaction.TransactionStatus tx) {`,
    `        txManager.commit(tx);`,
    `    }`,
    ``,
    `    public void rollback(org.springframework.transaction.TransactionStatus tx) {`,
    `        if (!tx.isCompleted()) {`,
    `            txManager.rollback(tx);`,
    `        }`,
    `    }`,
    ``,
    `    /** A step that commits on its own has committed. */`,
    `    public void committed(String workflow, String step) {`,
    `        CatalogLog.event(${javaLogEvent("stepCommitted")}, "workflow", workflow, "step", step);`,
    `    }`,
    ``,
    `    /** Logs a failed step.  A failure inside a named step block carries the`,
    `     *  block's name to the problem answer: the innermost named step wins. */`,
    `    public RuntimeException failed(String workflow, String step, RuntimeException err, boolean named) {`,
    `        ${failed("step")}`,
    `        if (named) {`,
    `            var request = org.springframework.web.context.request.RequestContextHolder.getRequestAttributes();`,
    `            if (request != null && request.getAttribute("${STEP_REQUEST_ATTRIBUTE}", org.springframework.web.context.request.RequestAttributes.SCOPE_REQUEST) == null) {`,
    `                request.setAttribute("${STEP_REQUEST_ATTRIBUTE}", step, org.springframework.web.context.request.RequestAttributes.SCOPE_REQUEST);`,
    `            }`,
    `        }`,
    `        return err;`,
    `    }`,
    ``,
    `    /** Runs the undos of the committed steps, newest first; one that fails is`,
    `     *  logged and the rest still run. */`,
    `    public void runUndos(String workflow, List<java.util.Map.Entry<String, Runnable>> undos) {`,
    `        for (int i = undos.size() - 1; i >= 0; i--) {`,
    `            var undo = undos.get(i);`,
    `            try {`,
    `                undo.getValue().run();`,
    `            } catch (RuntimeException err) {`,
    `                ${failed("undo.getKey()")}`,
    `            }`,
    `        }`,
    `        undos.clear();`,
    `    }`,
    `}`,
    ``,
  );
}

/** `config/TxSavepoint.java`: how a handler that answers an expected failure
 *  rolls back.  Alone in its transaction it marks the transaction
 *  rollback-only; inside a caller's transaction it rolls back to a savepoint
 *  taken on entry and drops the persistence context, so the caller's earlier
 *  writes stand and the handler's own do not. */
export function renderJavaTxSavepoint(basePkg: string): string {
  return lines(
    `package ${configPkg(basePkg)};`,
    ``,
    `import jakarta.persistence.EntityManager;`,
    `import org.hibernate.Session;`,
    `import org.springframework.transaction.interceptor.TransactionAspectSupport;`,
    ``,
    `/** The rollback of a handler that answers an expected failure. */`,
    `public final class TxSavepoint {`,
    `    private TxSavepoint() {}`,
    ``,
    `    /** A savepoint when the handler joined a transaction its caller opened;`,
    `     *  null when the handler's own call opened the transaction. */`,
    `    public static java.sql.Savepoint open(EntityManager em) {`,
    `        if (TransactionAspectSupport.currentTransactionStatus().isNewTransaction()) {`,
    `            return null;`,
    `        }`,
    `        em.flush();`,
    `        return em.unwrap(Session.class).doReturningWork(connection -> connection.setSavepoint());`,
    `    }`,
    ``,
    `    /** Discards the handler's writes: the whole transaction when it is the`,
    `     *  handler's own, its part of the caller's transaction otherwise. */`,
    `    public static void rollback(EntityManager em, java.sql.Savepoint savepoint) {`,
    `        if (savepoint == null) {`,
    `            TransactionAspectSupport.currentTransactionStatus().setRollbackOnly();`,
    `            return;`,
    `        }`,
    `        em.unwrap(Session.class).doWork(connection -> connection.rollback(savepoint));`,
    `        em.clear();`,
    `    }`,
    `}`,
    ``,
  );
}

/** The `send` and `step` leaves of the Java workflow statement target. */
export function javaStepLeaves(
  cx: JavaStepRendering,
  renderArg: (e: ExprIR) => string,
  /** Bindings of a send's `T or E` result: the wire union family answers it. */
  sentUnions: Set<string>,
  /** Hosts the let-bound send's type: the bound name's Java spelling. */
  bound: (name: string) => string,
): Required<Pick<WorkflowStmtTarget, "send" | "step">> {
  const hoisted = new Set<string>();
  let seq = 0;
  const wf = JSON.stringify(cx.workflow);
  const steps = STEPS_FIELD;

  const sentOf = (st: Extract<WorkflowStmtIR, { kind: "send" }>) => {
    const sent = cx.records(st.context, st.record);
    if (!sent) {
      throw new Error(
        `workflow send of ${st.context}.${st.record}: the record has no request record (its one catcher is a workflow create or a paged handler)`,
      );
    }
    return sent;
  };

  const callOf = (st: Extract<WorkflowStmtIR, { kind: "send" }>): string => {
    const sent = sentOf(st);
    const given = new Map(st.fields.map((f) => [f.name, f.value]));
    const args = sent.fields.map((f) => {
      const v = given.get(f.name);
      if (v) return renderArg(v);
      if (f.default) return renderArg(f.default);
      return "null";
    });
    return `${sent.busField}.send(new ${sent.record}(${args.join(", ")}))`;
  };

  /** `let` a send binds, declared ahead of its try block so the statements
   *  after it (and an `undo` closure) see it. */
  const declare = (st: Extract<WorkflowStmtIR, { kind: "send" }>, indent: string): string[] => {
    if (!st.result) return [];
    const name = bound(st.result.name);
    if (hoisted.has(name)) return [];
    hoisted.add(name);
    if (st.result.type.kind === "union") sentUnions.add(st.result.name);
    return [`${indent}${sentOf(st).result} ${name};`];
  };

  /** `let` a block's sends bind, declared ahead of the block. */
  const hoistLets = (body: readonly WorkflowStmtIR[], indent: string): string[] =>
    body.flatMap((s) => (s.kind === "send" ? declare(s, indent) : []));

  const failure = (
    indent: string,
    n: number,
    name: string,
    named: boolean,
    undoTx?: string,
  ): string[] => [
    `${indent}} catch (RuntimeException __e${n}) {`,
    ...(undoTx ? [`${indent}    ${steps}.rollback(${undoTx});`] : []),
    `${indent}    throw ${steps}.failed(${wf}, ${name}, __e${n}, ${named});`,
    `${indent}}`,
  ];

  return {
    send: (st, indent) => {
      const step = cx.plan.get(st);
      const inner = `${indent}    `;
      const call = callOf(st);
      const target = st.result ? `${bound(st.result.name)} = ` : "";
      if (!step) {
        // A send inside a block joins the block's transaction.
        return [`${indent}${st.result ? `${target}${call}` : call};`];
      }
      seq += 1;
      const n = seq;
      const own = step.mode === "own-commit";
      const name = JSON.stringify(step.name);
      const tx = `__tx${n}`;
      return [
        ...declare(st, indent),
        ...(own ? [`${indent}var ${tx} = ${steps}.begin();`] : []),
        `${indent}try {`,
        `${inner}${target}${call};`,
        ...(own
          ? [`${inner}${steps}.commit(${tx});`, `${inner}${steps}.committed(${wf}, ${name});`]
          : []),
        ...failure(indent, n, name, false, own ? tx : undefined),
      ];
    },

    step: (st, indent, render) => {
      const step = cx.plan.get(st);
      if (!step) throw new Error(`workflow step '${st.name}' has no entry in the step plan`);
      const name = JSON.stringify(st.name);
      const inner = `${indent}    `;
      const out = hoistLets(st.body, indent);
      seq += 1;
      const n = seq;
      if (step.mode === "joins") {
        out.push(`${indent}try {`, ...render(st.body, inner), ...failure(indent, n, name, true));
        return out;
      }
      const tx = `__tx${n}`;
      out.push(
        `${indent}var ${tx} = ${steps}.begin();`,
        `${indent}try {`,
        ...render(st.body, inner),
        `${inner}${steps}.commit(${tx});`,
        `${inner}${steps}.committed(${wf}, ${name});`,
        ...failure(indent, n, name, true, tx),
      );
      if (step.compensation === "undo" && st.compensation.kind === "undo") {
        const undo = st.compensation.body;
        seq += 1;
        const m = seq;
        const undoTx = `__tx${m}`;
        const deeper = `${inner}    `;
        out.push(
          `${indent}${UNDO_LIST}.add(new java.util.AbstractMap.SimpleImmutableEntry<String, Runnable>(${name}, () -> {`,
          `${inner}var ${undoTx} = ${steps}.begin();`,
          `${inner}try {`,
          ...render(undo, deeper),
          `${deeper}${steps}.commit(${undoTx});`,
          `${inner}} catch (RuntimeException __e${m}) {`,
          `${deeper}${steps}.rollback(${undoTx});`,
          `${deeper}throw __e${m};`,
          `${inner}}`,
          `${indent}}));`,
        );
      }
      return out;
    },
  };
}
