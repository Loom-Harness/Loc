// The request a handler's record stands for.
//
// A derived route (a frozen backend's surface of `routes(of: S)`) states
// its request as a declared `command`
// record (`declaredRequestFor`) and judges it with one named schema per slot:
// the create request, or a public operation's request.  A route that reaches
// a handler taking that same record is the same slot, so it answers the same
// request, decided by the record the handler takes and nothing else:
//
//   - the record names its slot: the aggregate and, for an operation, the
//     operation whose request it declares (`requestSlotOf`);
//   - the slot's schema is the derived route's: the same component, the same
//     fields, the same refinements.  A backend renders the component its
//     derived router already declares, not a second copy;
//   - an `update` that is a merge patch (RS-47) takes every field optional.  A
//     handler applies the patch when it passes the record's fields to that
//     operation on the row it loaded (`mergePatchArgs`): a field the body
//     leaves out keeps the stored value, and `null` clears an optional one.
//     A handler that reads the record any other way keeps every field
//     required, because nothing would fill the absent ones.
//   - such a call judges the update's gates as the derived route does: a
//     parameter gate reads the merged argument, and a mask write gate runs
//     only when the body carries the masked key (`patchGatePresenceArg`), so
//     a caller who cannot read the field may still patch the others.
//
// Every backend reads these; none re-derives them.

import type {
  AggregateIR,
  BoundedContextIR,
  CommandHandlerIR,
  ExprIR,
  OperationIR,
  PayloadIR,
  QueryHandlerIR,
  RouteIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { emitsRestCreate } from "../util/canonical-lifecycle.js";
import { declaredOperationCommandFor } from "../util/declared-request.js";
import { requestRecordFor } from "../util/handler-contracts.js";
import { mergePatchFields } from "../util/merge-patch.js";
import { maskWritePresenceParam, type RequiresStmtIR } from "../util/op-gates.js";
import { routedParamSource } from "../util/routed-handler.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { createRequestRecord } from "./create-request.js";

/** What a request record is the request of. */
export interface RequestSlot {
  readonly kind: "create" | "operation";
  readonly aggregate: AggregateIR;
  /** The operation a `kind: "operation"` slot's request declares. */
  readonly operation?: OperationIR;
  readonly record: PayloadIR;
}

/** The create or operation slot `record` declares the request of, or undefined
 *  for a record that is neither (a hand-written command, a query). */
export function requestSlotOf(ctx: BoundedContextIR, record: PayloadIR): RequestSlot | undefined {
  for (const aggregate of ctx.aggregates) {
    // An abstract base has no request of its own.
    if (aggregate.isAbstract) continue;
    if (emitsRestCreate(aggregate) && createRequestRecord(ctx.payloads, aggregate) === record) {
      return { kind: "create", aggregate, operation: undefined, record };
    }
    const operation = aggregate.operations.find(
      (op) =>
        !op.canonical &&
        op.visibility === "public" &&
        declaredOperationCommandFor(ctx.payloads, aggregate, op.name) === record,
    );
    if (operation) return { kind: "operation", aggregate, operation, record };
  }
  return undefined;
}

/** The field of a merge-patch request record an operation-call argument reads
 *  (`cmd.title`), or undefined for any other argument. */
function patchedField(arg: ExprIR): { param: string; field: string } | undefined {
  if (arg.kind !== "member" || arg.receiver.kind !== "ref") return undefined;
  if (arg.receiver.refKind !== "param") return undefined;
  return { param: arg.receiver.name, field: arg.member };
}

/** One argument of a patched call.  `unsent`: the record has no such field,
 *  so the argument is the row's own value. */
export interface PatchedArg {
  readonly field: string;
  readonly record: string;
  readonly unsent?: true;
}

/** For an operation call that applies a merge patch, the request field each
 *  argument reads: the call passes, to a merge-patch `update`, the same-named
 *  field of the request record that update declares.  Undefined when the call
 *  is not one.  `loadedVar` is the local holding the row the patch is applied
 *  to; an absent field's argument is that row's stored value. */
export function mergePatchArgs(
  ctx: BoundedContextIR,
  st: Extract<WorkflowStmtIR, { kind: "op-call" }>,
): readonly PatchedArg[] | undefined {
  const agg = ctx.aggregates.find((a) => a.name === st.aggName);
  const op = agg?.operations.find((o) => o.name === st.op);
  const fields = op ? mergePatchFields(op) : null;
  if (!agg || !op || !fields || !st.fromRecord || st.args.length !== fields.length) {
    return undefined;
  }
  const out: PatchedArg[] = [];
  const unsent: number[] = [];
  let record: PayloadIR | undefined;
  for (let i = 0; i < fields.length; i++) {
    const arg = st.args[i]!;
    const read = patchedField(arg);
    const receiver = arg.kind === "member" ? arg.receiverType : undefined;
    if (arg.kind === "member" && arg.receiver.kind === "ref" && arg.receiver.name === st.target) {
      unsent.push(i);
      continue;
    }
    if (!read || read.field !== fields[i]!.name) return undefined;
    if (receiver?.kind !== "entity" || receiver.declKind !== "command") return undefined;
    const rec = ctx.payloads.find((p) => p.name === receiver.name);
    if (!rec) return undefined;
    record ??= rec;
    if (rec !== record) return undefined;
    out.push({ field: read.field, record: rec.name });
  }
  if (!record) return undefined;
  for (const i of unsent)
    out.splice(i, 0, { field: fields[i]!.name, record: record.name, unsent: true });
  return out;
}

/** True when gate `g` guards a field the call's record does not carry at all,
 *  so it never runs on this call. */
export function patchGateNeverRuns(
  ctx: BoundedContextIR,
  st: Extract<WorkflowStmtIR, { kind: "op-call" }>,
  g: RequiresStmtIR,
): boolean {
  const i = patchGatePresenceArg(ctx, st, g);
  return i !== undefined && mergePatchArgs(ctx, st)?.[i]?.unsent === true;
}

/** For an operation call that applies a merge patch (`mergePatchArgs`), the
 *  index of the argument whose PRESENCE conditions gate `g` of the called
 *  operation, or undefined when the gate runs unconditionally.  A mask write
 *  gate guards a field the patch writes only when the body carries its key;
 *  an absent key keeps the stored value, which every caller may keep.  The
 *  condition reads the request field itself, not the merged argument. */
export function patchGatePresenceArg(
  ctx: BoundedContextIR,
  st: Extract<WorkflowStmtIR, { kind: "op-call" }>,
  g: RequiresStmtIR,
): number | undefined {
  if (!mergePatchArgs(ctx, st)) return undefined;
  const op = ctx.aggregates
    .find((a) => a.name === st.aggName)
    ?.operations.find((o) => o.name === st.op);
  const key = op ? maskWritePresenceParam(op, g) : undefined;
  if (!op || key === undefined) return undefined;
  const i = op.params.findIndex((p) => p.name === key);
  return i >= 0 ? i : undefined;
}

/** The request records whose body a handler applies as a merge patch: the
 *  records its operation calls pass to a merge-patch `update`. */
export function handlerMergePatchRecords(
  ctx: BoundedContextIR,
  handler: CommandHandlerIR | QueryHandlerIR,
): ReadonlySet<string> {
  const out = new Set<string>();
  if (handler.extern) return out;
  for (const root of handler.statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind !== "op-call") return;
      for (const a of mergePatchArgs(ctx, st) ?? []) if (!a.unsent) out.add(a.record);
    });
  }
  return out;
}

/** The derived request a route's handler carries. */
export interface RoutedRequest {
  readonly slot: RequestSlot;
  /** The handler param holding the record. */
  readonly param: string;
  /** The handler applies the slot's merge patch (RS-47): every body field is
   *  optional on the wire and an absent one keeps the stored value. */
  readonly patched: boolean;
  /** The record fields that ride the body, in record order. */
  readonly bodyFields: readonly string[];
}

/** The derived request `route`'s handler carries, when its body is exactly
 *  that slot's request: the handler takes the slot's record alone, and the
 *  record's body fields are the slot's request fields.  Undefined when the
 *  body is anything else (the route then spells its own schema).  A slot that
 *  is a merge patch is carried only by a handler that applies it. */
export function routedRequestSlot(
  ctx: BoundedContextIR,
  route: RouteIR,
  handler: CommandHandlerIR | QueryHandlerIR,
): RoutedRequest | undefined {
  if (handler.extern || handler.params.length !== 1) return undefined;
  const param = handler.params[0]!;
  const record = requestRecordFor(param.type, ctx);
  const slot = record ? requestSlotOf(ctx, record) : undefined;
  if (!record || !slot) return undefined;
  const patch = !!slot.operation && mergePatchFields(slot.operation) !== null;
  const patched = patch && handlerMergePatchRecords(ctx, handler).has(record.name);
  if (patch && !patched) return undefined;
  const bodyFields = record.fields
    .filter((f) => routedParamSource(f.name, route, false) === "body")
    .map((f) => f.name);
  const requestFields =
    slot.kind === "create"
      ? record.fields.map((f) => f.name)
      : (slot.operation?.params ?? []).map((q) => q.name);
  // A request with no body field (an operation with no parameters) has no
  // request to carry.
  const same =
    bodyFields.length > 0 &&
    bodyFields.length === requestFields.length &&
    bodyFields.every((n) => requestFields.includes(n));
  return same ? { slot, param: param.name, patched, bodyFields } : undefined;
}

/** The request type of each patched field: the update PARAMETER's, not the
 *  record field's.  A record may type a required parameter's field `T?` to say
 *  it can be left out; a `null` sent for it is still refused. */
export function handlerPatchedTypes(
  ctx: BoundedContextIR,
  handler: CommandHandlerIR | QueryHandlerIR,
): ReadonlyMap<string, TypeIR> {
  const out = new Map<string, TypeIR>();
  if (handler.extern) return out;
  for (const root of handler.statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind !== "op-call") return;
      const patched = mergePatchArgs(ctx, st);
      if (!patched) return;
      const op = ctx.aggregates
        .find((a) => a.name === st.aggName)
        ?.operations.find((o) => o.name === st.op);
      for (const a of patched) {
        const param = a.unsent ? undefined : op?.params.find((q) => q.name === a.field);
        if (param) out.set(a.field, param.type);
      }
    });
  }
  return out;
}

/** The request fields a handler applies as a merge patch: the arguments its
 *  operation calls take from a merge-patch update's record.  A backend whose
 *  request is a key map leaves these keys out of the map it hands the
 *  operation when the body left them out. */
export function handlerPatchedFields(
  ctx: BoundedContextIR,
  handler: Pick<CommandHandlerIR | QueryHandlerIR, "statements"> & { readonly extern?: unknown },
): ReadonlySet<string> {
  const out = new Set<string>();
  if (handler.extern) return out;
  for (const root of handler.statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind !== "op-call") return;
      for (const a of mergePatchArgs(ctx, st) ?? []) if (!a.unsent) out.add(a.field);
    });
  }
  return out;
}
