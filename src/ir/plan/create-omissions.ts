// The request fields whose absence a create decides.
//
// An optional aggregate field with a default takes the default when the create
// is not given it, and `null` when it is given `null`.  A command field that a
// handler hands straight on (`Hand.create(n: cmd.n)`) therefore reaches the
// factory in three states: left out, `null`, or a value.  A command field with
// a default of its own is never left out: the record fills it.
//
// Everything else in the body reads a left-out optional field as `null`.

import type {
  AggregateIR,
  BoundedContextIR,
  CommandHandlerIR,
  ExprIR,
  FieldIR,
  QueryHandlerIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { requestRecordFor } from "../util/handler-contracts.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import { handlerPatchedFields } from "./request-slot.js";

const nullable = (f: Pick<FieldIR, "type" | "optional">): boolean =>
  f.optional === true || f.type.kind === "optional";

/** A create keeps an explicit `null` for `f` apart from leaving `f` out. */
export function createKeepsNull(f: FieldIR): boolean {
  return f.default !== undefined && nullable(f);
}

export interface CreateOmissions {
  /** The command fields the body hands on as they came, absence included. */
  readonly fields: ReadonlySet<string>;
  /** The body reads one of them elsewhere too, or the whole record. */
  readonly readBeside: boolean;
}

const NONE: CreateOmissions = { fields: new Set(), readBeside: false };

type Create = Extract<WorkflowStmtIR, { kind: "factory-let" }>;

/** The fields of `param` that `st` hands to a create field of its own default. */
function handedOn(
  aggregates: readonly AggregateIR[],
  st: Create,
  param: string,
): { field: string; arg: ExprIR }[] {
  const agg = aggregates.find((a) => a.name === st.aggName);
  return st.fields.flatMap(({ name, value }) => {
    const target = agg?.fields.find((f) => f.name === name);
    return target &&
      createKeepsNull(target) &&
      value.kind === "member" &&
      value.receiver.kind === "ref" &&
      value.receiver.refKind === "param" &&
      value.receiver.name === param
      ? [{ field: value.member, arg: value }]
      : [];
  });
}

export function createOmissions(
  ctx: BoundedContextIR,
  handler: CommandHandlerIR | QueryHandlerIR,
): CreateOmissions {
  const [param] = handler.params;
  if (handler.extern || !param || handler.params.length !== 1) return NONE;
  const record = requestRecordFor(param.type, ctx);
  if (record?.kind !== "command") return NONE;
  // A field the handler also applies as a merge patch is already kept absent.
  const patched = handlerPatchedFields(ctx, handler);
  const mayBeLeftOut = new Set(
    record.fields
      .filter((f) => nullable(f) && f.default === undefined && !patched.has(f.name))
      .map((f) => f.name),
  );
  const fields = new Set<string>();
  const handed = new Set<ExprIR>();
  for (const root of handler.statements)
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind !== "factory-let") return;
      for (const { field, arg } of handedOn(ctx.aggregates, st, param.name)) {
        if (!mayBeLeftOut.has(field)) continue;
        fields.add(field);
        handed.add(arg);
      }
    });
  if (fields.size === 0) return NONE;
  let readBeside = false;
  const fieldReads = new Set<ExprIR>();
  const read = (e: ExprIR): void => {
    if (e.kind === "member" && e.receiver.kind === "ref" && e.receiver.name === param.name) {
      fieldReads.add(e.receiver);
      if (fields.has(e.member) && !handed.has(e)) readBeside = true;
    } else if (e.kind === "ref" && e.refKind === "param" && e.name === param.name) {
      if (!fieldReads.has(e)) readBeside = true;
    }
  };
  for (const root of handler.statements) walkWorkflowStmtExprsDeep(root, read);
  walkExprDeep(handler.returnValue, read);
  walkExprDeep(handler.rateLimit?.key, read);
  return { fields, readBeside };
}

/** The omissions a create argument belongs to: `value` is `cmd.<field>` of the
 *  one handler its command has, handed on as it came. */
export function handedOnAsSent(
  ctx: BoundedContextIR,
  value: ExprIR,
): { field: string; readBeside: boolean } | undefined {
  if (value.kind !== "member" || value.receiver.kind !== "ref") return undefined;
  if (value.receiver.refKind !== "param" || value.receiverType.kind !== "entity") return undefined;
  const record = value.receiverType.name;
  const handler = ctx.commandHandlers?.find((h) => {
    const t = h.params[0]?.type;
    return t?.kind === "entity" && t.name === record;
  });
  if (!handler) return undefined;
  const { fields, readBeside } = createOmissions(ctx, handler);
  return fields.has(value.member) ? { field: value.member, readBeside } : undefined;
}
