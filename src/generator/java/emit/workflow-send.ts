import type { ExprIR, FieldIR, WorkflowIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import type { WorkflowStmtTarget } from "../../_workflow/stmt-target.js";
import { configPkg } from "../layout.js";

// ---------------------------------------------------------------------------
// Workflow `send` -> Spring.
//
// A send calls the context bus inside the transaction the body holds: the
// handler joins it and commits with it, and the handler's events reach their
// `AFTER_COMMIT` listeners then.  A sent handler that answers an expected
// failure rolls back to a savepoint it took on entry (`TxSavepoint`), so it
// undoes its own work only.  `sendPrincipal` says whose `currentUser` the
// dispatch is given.
// ---------------------------------------------------------------------------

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

export interface JavaSendRendering {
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

/** True when some workflow of `contexts` holds a workflow `send`. */
export function contextsHoldSends(
  contexts: readonly { readonly workflows: readonly WorkflowIR[] }[],
): boolean {
  let found = false;
  for (const ctx of contexts)
    for (const wf of ctx.workflows)
      for (const body of workflowBodies(wf))
        for (const st of body)
          walkWorkflowStmtsDeep(st, (n) => {
            if (n.kind === "send") found = true;
          });
  return found;
}

/** The sends of one body, and what its rendering needs injected. */
export interface BodySends {
  /** The records its sends dispatch, as `<context>.<record>`. */
  readonly sent: readonly { readonly context: string; readonly record: string }[];
}

/** The sends of `statements`; undefined when the body holds none. */
export function bodySends(statements: readonly WorkflowStmtIR[]): BodySends | undefined {
  const sent: { context: string; record: string }[] = [];
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send") sent.push({ context: n.context, record: n.record });
    });
  return sent.length === 0 ? undefined : { sent };
}

/** The injected beans a body's sends need: one bus per sent context, in
 *  first-use order. */
export function sendDependencies(
  sends: readonly BodySends[],
  records: SentRecordResolver,
): { field: string; type: string }[] {
  const beans = new Map<string, string>();
  for (const s of sends)
    for (const { context, record } of s.sent) {
      const sent = records(context, record);
      if (sent) beans.set(sent.busField, sent.bus);
    }
  return [...beans].map(([field, type]) => ({ field, type }));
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

/** The `send` leaf of the Java workflow statement target. */
export function javaSendLeaf(
  cx: JavaSendRendering,
  renderArg: (e: ExprIR) => string,
  /** Bindings of a send's `T or E` result: the wire union family answers it. */
  sentUnions: Set<string>,
  /** Hosts the let-bound send's type: the bound name's Java spelling. */
  bound: (name: string) => string,
): Required<Pick<WorkflowStmtTarget, "send">> {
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

  return {
    send: (st, indent) => {
      const call = callOf(st);
      if (!st.result) return [`${indent}${call};`];
      if (st.result.type.kind === "union") sentUnions.add(st.result.name);
      return [`${indent}${sentOf(st).result} ${bound(st.result.name)} = ${call};`];
    },
  };
}
