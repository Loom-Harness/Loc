// What a `let r = send <Record> { … }` binds: the declared result of the one
// declaration that catches the record, in the record's own context.  The
// typing pass and lowering both read it here, so a binding's type cannot
// differ between them.  Which handler catches the record is the command bus's
// rule (`src/ir/plan/command-bus.ts`), restated over the AST; a record with
// none or several types as nothing (`loom.workflow-send-handler` names why).

import { startRecordName } from "../util/start-record.js";
import {
  type BoundedContext,
  isCommandHandler,
  isNamedType,
  isPayloadDecl,
  isQueryHandler,
  isWorkflow,
  type TypeRef,
  type Workflow,
} from "./generated/ast.js";

export type SendAnswer =
  /** The handler's (or workflow `create`'s) declared result type. */
  | { readonly kind: "declared"; readonly type: TypeRef }
  /** A workflow `create` with no declared result answers the started
   *  instance's id. */
  | { readonly kind: "instance"; readonly workflow: Workflow };

function isRecordParam(params: readonly { type: TypeRef }[], record: string): boolean {
  if (params.length !== 1) return false;
  const base = params[0]!.type.base;
  return isNamedType(base) && base.target?.$refText.split(".").at(-1) === record;
}

export function sendAnswer(ctx: BoundedContext, record: string): SendAnswer | undefined {
  const out: (SendAnswer | undefined)[] = [];
  const declared = ctx.members.some(
    (m) => isPayloadDecl(m) && m.name === record && (m.kind === "command" || m.kind === "query"),
  );
  for (const m of ctx.members) {
    if ((isCommandHandler(m) || isQueryHandler(m)) && isRecordParam(m.params, record)) {
      out.push(m.returnType ? { kind: "declared", type: m.returnType } : undefined);
    } else if (isWorkflow(m)) {
      // A positional create catches its implicit record (`Start<W>`, `<Name><W>` for a
      // named one), unless the context declares a record of that name.
      for (const c of m.members) {
        if (c.$type !== "WorkflowCreateDecl" || c.correlation) continue;
        const positional =
          !declared &&
          record === startRecordName(m.name, c.name ?? null) &&
          !isRecordParam(c.params, record);
        if (!isRecordParam(c.params, record) && !positional) continue;
        out.push(
          c.returnType
            ? { kind: "declared", type: c.returnType }
            : { kind: "instance", workflow: m },
        );
      }
    }
  }
  return out.length === 1 ? out[0] : undefined;
}
