// What a workflow's command route reads from its request body.
//
// A create that takes its parameters positionally is started by a flat body of
// those parameters.  A create that takes one declared `command` record
// (`create(c: FileClaim)`) is started by the record itself, also flat: the
// body IS the record, and the create's one parameter is built from the whole
// body rather than from a key of it.  This one fact answers both, so every
// reader of the request wire — the OpenAPI request component, the node route's
// body schema and bindings, the e2e body check, the frontend contract and its
// forms — spells the same body.

import type { ParamIR, PayloadIR, TypeIR, WorkflowIR } from "../types/loom-ir.js";

/** The slice of a context this fact reads. */
export interface WorkflowRequestContext {
  readonly payloads?: readonly PayloadIR[];
}

/** The declared `command` record a workflow's start takes as its only
 *  parameter, with that parameter's name; undefined for a positional start. */
export function workflowStartRecord(
  wf: Pick<WorkflowIR, "params">,
  ctx: WorkflowRequestContext,
): { readonly param: string; readonly record: PayloadIR } | undefined {
  if (wf.params.length !== 1) return undefined;
  const p = wf.params[0]!;
  if (p.type.kind !== "entity" || p.type.declKind !== "command") return undefined;
  const name = p.type.name;
  const record = (ctx.payloads ?? []).find((r) => r.name === name && r.kind === "command");
  return record ? { param: p.name, record } : undefined;
}

/** The fields of the request body a workflow's command route reads: the record's
 *  fields for a record start, the create's parameters otherwise. */
export function workflowRequestParams(
  wf: Pick<WorkflowIR, "params">,
  ctx: WorkflowRequestContext,
): readonly ParamIR[] {
  const start = workflowStartRecord(wf, ctx);
  if (!start) return wf.params;
  return start.record.fields.map((f) => {
    const type: TypeIR =
      f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type;
    return { name: f.name, type, ...(f.default ? { default: f.default } : {}) };
  });
}
