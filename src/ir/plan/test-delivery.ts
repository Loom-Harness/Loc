// What a system's `test e2e` blocks ask of the running backends about delivery:
// `settle` / `expect(settle).toPark()` need the settle hook, `fail send X` the
// send-fault switch.  A system whose tests use neither carries neither.

import type { DeclaredSystemIR, TestE2EIR, TestStmtIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";

export const settlesDelivery = (statements: readonly TestStmtIR[]): boolean =>
  statements.some((s) => s.kind === "settle" || s.kind === "expect-park");

export const failsSends = (statements: readonly TestStmtIR[]): boolean =>
  statements.some((s) => s.kind === "fail-send");

/** The blocks that act on delivery. */
export const deliveryTests = (sys: DeclaredSystemIR): TestE2EIR[] =>
  sys.e2eTests.filter((t) => settlesDelivery(t.statements) || failsSends(t.statements));

export const usesSettle = (sys: DeclaredSystemIR): boolean =>
  sys.e2eTests.some((t) => settlesDelivery(t.statements));

export const usesSendFaults = (sys: DeclaredSystemIR): boolean =>
  sys.e2eTests.some((t) => failsSends(t.statements));

/** Every `<Context>.<Record>` some workflow body sends. */
export function sentRecordNames(sys: DeclaredSystemIR): Set<string> {
  const out = new Set<string>();
  const visit = (statements: readonly WorkflowStmtIR[]): void => {
    for (const s of statements) {
      walkWorkflowStmtsDeep(s, (n) => {
        if (n.kind === "send") out.add(`${n.context}.${n.record}`);
      });
    }
  };
  for (const sd of sys.subdomains) {
    for (const c of sd.contexts) {
      for (const wf of c.workflows) {
        visit(wf.statements);
        for (const r of wf.subscriptions ?? []) visit(r.statements);
        for (const r of wf.creates ?? []) visit(r.statements);
      }
    }
  }
  return out;
}

/** The records a `fail send` line means: its qualified name, or every sent
 *  record of that name. */
export function failedRecords(
  sys: DeclaredSystemIR,
  line: Extract<TestStmtIR, { kind: "fail-send" }>,
): string[] {
  return [...sentRecordNames(sys)].filter((k) =>
    line.context ? k === `${line.context}.${line.record}` : k.endsWith(`.${line.record}`),
  );
}
