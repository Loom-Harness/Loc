// The request fields whose absence a create decides.
//
// An optional aggregate field with a default takes the default when the create
// is not given it, and `null` when it is given `null`.  A request field that a
// body hands straight on (`Hand.create(n: cmd.n)`) therefore reaches the factory
// in three states: left out, `null`, or a value.  So does one handed on through a
// `send` whose handler hands it on in turn.  A field with a default of its own is
// never left out: the request fills it.
//
// Everything else in the body reads a left-out optional field as `null`, and an
// event has no field left out.
//
// The hand-written body of an `extern` handler is not in the model, so it gets every
// such field as it was sent, whatever it does with it.  Its gates are in the model, and
// read one left out as `null`.

import type {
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
import { sentHandler } from "./route-handler.js";
import { startHandler, workflowStartFor } from "./workflow-start.js";

const nullable = (f: Pick<FieldIR, "type"> & { readonly optional?: boolean }): boolean =>
  f.optional === true || f.type.kind === "optional";

/** A create keeps an explicit `null` for `f` apart from leaving `f` out. */
export function createKeepsNull(f: FieldIR): boolean {
  return f.default !== undefined && nullable(f);
}

/** The body a request runs: a handler's, or a workflow start's. */
export type RequestBody = Pick<
  CommandHandlerIR | QueryHandlerIR,
  "params" | "statements" | "returnValue" | "rateLimit"
> & { readonly extern?: boolean };

export interface CreateOmissions {
  /** The request fields the body hands on as they came, absence included: those of
   *  its one record parameter, or the parameters that are the fields themselves. */
  readonly fields: ReadonlySet<string>;
  /** The parameter that holds the record, where there is one. */
  readonly whole?: string;
  /** Each value the body hands on that way, and its field. */
  readonly handed: ReadonlyMap<ExprIR, string>;
  /** The body reads one of them elsewhere too, or the whole record. */
  readonly readBeside: boolean;
}

const NONE: CreateOmissions = { fields: new Set(), handed: new Map(), readBeside: false };

const unwrapped = (e: ExprIR): ExprIR => (e.kind === "paren" ? unwrapped(e.inner) : e);

export function createOmissions(
  ctx: BoundedContextIR,
  body: RequestBody,
  /** The context a `send` names. */
  named: (context: string) => BoundedContextIR | undefined,
  /** The records whose body is being asked, for a send that comes round. */
  asking: ReadonlySet<string> = new Set(),
): CreateOmissions {
  const [only] = body.params;
  const record = body.params.length === 1 && only ? requestRecordFor(only.type, ctx) : undefined;
  if (record && record.kind !== "command") return NONE;
  const whole = record ? only!.name : undefined;
  // A field the body also applies as a merge patch is already kept absent.
  const patched = handlerPatchedFields(ctx, body);
  const optional = new Set(
    (record?.fields ?? body.params)
      .filter((f) => nullable(f) && f.default === undefined && !patched.has(f.name))
      .map((f) => f.name),
  );
  if (optional.size === 0) return NONE;

  /** The request field `e` is, unchanged. */
  const fieldOf = (e: ExprIR): string | undefined => {
    const own = unwrapped(e);
    if (whole === undefined)
      return own.kind === "ref" && own.refKind === "param" ? own.name : undefined;
    return own.kind === "member" &&
      own.receiver.kind === "ref" &&
      own.receiver.refKind === "param" &&
      own.receiver.name === whole
      ? own.member
      : undefined;
  };
  /** The fields of what `st` builds that tell left out from `null`. */
  const tellsApart = (st: WorkflowStmtIR): ((field: string) => boolean) | undefined => {
    if (st.kind === "factory-let") {
      const agg = ctx.aggregates.find((a) => a.name === st.aggName);
      return (field) => agg?.fields.some((f) => f.name === field && createKeepsNull(f)) ?? false;
    }
    if (st.kind !== "send") return undefined;
    const { fields } = recordOmissions(named(st.context) ?? ctx, st.record, named, asking);
    return (field) => fields.has(field);
  };

  const handed = new Map<ExprIR, string>();
  for (const root of body.statements)
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind !== "factory-let" && st.kind !== "send") return;
      const apart = tellsApart(st);
      for (const { name, value } of st.fields) {
        const field = fieldOf(value);
        if (field !== undefined && optional.has(field) && apart?.(name)) handed.set(value, field);
      }
    });
  const fields = body.extern && whole !== undefined ? optional : new Set(handed.values());
  if (fields.size === 0) return NONE;

  const asSent = new Set([...handed.keys()].map(unwrapped));
  const receivers = new Set<ExprIR>();
  let readBeside = false;
  const read = (e: ExprIR): void => {
    if (e.kind === "member" && e.receiver.kind === "ref" && fieldOf(e) !== undefined)
      receivers.add(e.receiver);
    const field = e.kind === "paren" ? undefined : fieldOf(e);
    if (field !== undefined) readBeside ||= fields.has(field) && !asSent.has(e);
    else if (e.kind === "ref" && e.refKind === "param" && e.name === whole)
      readBeside ||= !receivers.has(e);
  };
  for (const root of body.statements) walkWorkflowStmtExprsDeep(root, read);
  walkExprDeep(body.returnValue, read);
  walkExprDeep(body.rateLimit?.key, read);
  return { fields, ...(whole === undefined ? {} : { whole }), handed, readBeside };
}

/** {@link createOmissions} of the body a `send` of `record` runs in `ctx`. */
export function recordOmissions(
  ctx: BoundedContextIR,
  record: string,
  named: (context: string) => BoundedContextIR | undefined,
  asking: ReadonlySet<string> = new Set(),
): CreateOmissions {
  const key = `${ctx.name}.${record}`;
  if (asking.has(key)) return NONE;
  const start = workflowStartFor(ctx, record);
  const body = start ? startHandler(start) : sentHandler(ctx, record)?.handler;
  return body ? createOmissions(ctx, body, named, new Set([...asking, key])) : NONE;
}
