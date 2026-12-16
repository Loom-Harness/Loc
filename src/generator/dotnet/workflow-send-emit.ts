import type { ExprIR, FieldIR, ParamIR, WorkflowStmtIR } from "../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../ir/util/walk.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import type { WorkflowStmtTarget } from "../_workflow/stmt-target.js";

// ---------------------------------------------------------------------------
// Workflow `send` → ASP.NET + Mediator.
//
// A send dispatches the record's request through the sender of the scope the
// body runs in: its handler joins the transaction the body holds, and the
// body's own commit makes it durable.  `sendPrincipal` says whose `currentUser`
// the sent command's gate is checked against.
// ---------------------------------------------------------------------------

/** The record a send dispatches to: the C# type of the handler's request and
 *  its parameters in constructor order. */
export interface SentRecordCs {
  /** The request record's fully qualified C# type. */
  readonly type: string;
  /** The request's constructor parameters, in order. */
  readonly params: readonly ParamIR[];
  /** The declared fields of the sent `command` / `query` record: the omitted
   *  ones take their default. */
  readonly fields: readonly FieldIR[];
}

/** Resolves `<context>.<record>` to the request the record's handler takes;
 *  undefined when the record's one catcher has no request type (a workflow
 *  `create`). */
export type SentRecordResolver = (context: string, record: string) => SentRecordCs | undefined;

export interface SendRendering {
  readonly records: SentRecordResolver;
  /** The C# expression of the sender the body itself dispatches through. */
  readonly bodySender: string;
}

/** True when a body holds a workflow `send`. */
export function hasSend(statements: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send") found = true;
    });
  return found;
}

/** True when a body binds a send's `T or E` result, whose union family lives
 *  in the entry-result namespace. */
export function bindsSentUnion(statements: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send" && n.result?.type.kind === "union") found = true;
    });
  return found;
}

/** The `send` leaf of the .NET workflow statement target. */
export function dotnetSendLeaf(
  cx: SendRendering,
  renderArg: (e: ExprIR) => string,
): Required<Pick<WorkflowStmtTarget, "send">> {
  const requestOf = (st: Extract<WorkflowStmtIR, { kind: "send" }>): string => {
    const sent = cx.records(st.context, st.record);
    if (!sent) {
      throw new Error(
        `workflow send of ${st.context}.${st.record}: the record has no request type (its one catcher is a workflow create)`,
      );
    }
    const given = new Map(st.fields.map((f) => [f.name, f.value]));
    const declared = new Map(sent.fields.map((f) => [f.name, f]));
    const args = sent.params.map((p) => {
      const v = given.get(p.name);
      if (v) return renderArg(v);
      const f = declared.get(p.name);
      if (f?.default) return renderArg(f.default);
      return f?.optional || f?.type.kind === "optional" ? "null" : "default!";
    });
    return `new ${sent.type}(${args.join(", ")})`;
  };

  return {
    send: (st, indent) => {
      const bind = st.result ? DOMAIN_NAMES.csharp.binding(st.result.name) : undefined;
      const declare = bind === undefined ? "" : `var ${bind} = `;
      return [
        `${indent}${declare}await ${cx.bodySender}.Send(${requestOf(st)}, cancellationToken);`,
      ];
    },
  };
}
