// How a workflow's own routes answer an instance: the two derived instance reads, and a
// create that returns its workflow.
//
// A handler answers an instance as the `<W>Instance` record, through that record's
// serializer.  Where the record names what an instance read shows, a workflow's own
// routes answer through it as well.  It does not always: a context without the
// `handlers` splice has none, and one written by hand may name fewer fields than the
// routes publish.  There the workflow has a serializer of its own
// (`host/workflows.wire.ts`).
//
// So a workflow's instance may have two shapes, and never two serializers of one shape.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { instanceWireName } from "../../../generator/typescript/instance-wire.js";
import { contextModules, NODE_MODULES } from "../../../generator/typescript/layout.js";
import {
  recordsState,
  servedArg,
  servedParam,
  servedStateLines,
} from "../../../generator/typescript/read-record.js";
import {
  absent,
  present,
  recordWireName,
  type ServedLines,
} from "../../../generator/typescript/record-wire.js";
import {
  hydrateFieldExpr,
  storedUnlikeDomain,
} from "../../../generator/typescript/repository-find-hydrate.js";
import { servesDerivedRoute } from "../../../ir/plan/derived-surface.js";
import { fieldsLinkFile } from "../../../ir/plan/file-links.js";
import type {
  BoundedContextIR,
  EnrichedBoundedContextIR,
  FieldIR,
  TypeIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { declarerIn } from "../../../ir/util/merge-contexts.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { instanceRecordName } from "../../../util/instance-record.js";
import { snake } from "../../../util/naming.js";
import { WORK } from "./body-frame.js";

/** Which of `wf`'s two instance reads the deployable serves by themselves: an api
 *  covers the context and no explicit route owns the slot. */
export function servedInstanceReads(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
): { readonly list: boolean; readonly byId: boolean } {
  const served = (sub: string): boolean =>
    !!wf.instanceWireShape &&
    servesDerivedRoute(ctx, "get", `${API_BASE_PATH}/workflows/${snake(wf.name)}${sub}`);
  return { list: served("/instances"), byId: served("/instances/{id}") };
}

/** The type of the `<W>Instance` record, where it holds exactly what an instance read
 *  of `wf` shows. */
export function instanceRecord(wf: WorkflowIR, ctx: BoundedContextIR): TypeIR | undefined {
  const name = instanceRecordName(wf.name);
  const record = ctx.payloads.find((p) => p.name === name && p.kind === "response");
  const shape = (fields: readonly Pick<FieldIR, "name" | "type" | "optional">[]): string =>
    JSON.stringify(fields.map((f) => [f.name, present(f.type), absent(f)]));
  return record && wf.instanceWireShape && shape(record.fields) === shape(wf.instanceWireShape)
    ? { kind: "entity", name, declKind: "response" }
    : undefined;
}

/** The instance `row` as a body holds it, a value of the workflow's `<W>Instance`
 *  record.  The store answers a state row's amounts and value objects in domain
 *  form, and its ids and enums as the columns' text. */
export function instanceInBody(row: string, wf: WorkflowIR, ctx: BoundedContextIR): string {
  if (wf.eventSourced) return row;
  return converted(row, ctx, wf.stateFields ?? []);
}

/** The instance `row` as its record's serializer takes it: the state the record names,
 *  as a body holds it. */
export function instanceOnRecord(row: string, wf: WorkflowIR, ctx: BoundedContextIR): string {
  if (wf.eventSourced) return row;
  const named = new Set(wf.instanceWireShape?.map((f) => f.name));
  return converted(
    row,
    ctx,
    (wf.stateFields ?? []).filter((f) => named.has(f.name)),
  );
}

function converted(row: string, ctx: BoundedContextIR, state: readonly FieldIR[]): string {
  const fields = state.flatMap((f) => {
    if (storedUnlikeDomain(f.type, ctx)) return [];
    const value = hydrateFieldExpr(f, row, ctx);
    return value === `${row}.${f.name}` ? [] : [`${f.name}: ${value}`];
  });
  return fields.length === 0 ? row : `{ ...${row}, ${fields.join(", ")} }`;
}

/** Whether an answered instance of `wf` is recorded. */
const recordsInstances = (wf: { readonly name: string }, ctx: EnrichedBoundedContextIR): boolean =>
  recordsState({ kind: "workflow", name: wf.name }, declarerIn(ctx, "workflows", wf));

/** How the serializer of `wf`'s instances names the one it answers, showing `fields`;
 *  undefined where nobody records them, which is the only place a record may leave the
 *  key out (`loom.disclosure-unnamed`).  Another tenant's instance is never read, so
 *  the entry belongs to the tenant the reader works in; one no tenant started is
 *  recorded there too. */
export function servedInstance(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  fields: readonly { readonly name: string }[],
): ServedLines | undefined {
  const key = wf.correlationField;
  if (!recordsInstances(wf, ctx) || !key) return undefined;
  const names = fields.map((f) => f.name);
  if (!names.includes(key)) return undefined;
  return {
    param: servedParam(),
    lines: servedStateLines({ kind: "workflow", name: wf.name }, declarerIn(ctx, "workflows", wf), {
      row: "r",
      key,
      fields: names,
      passes: () => undefined,
      nullable: () => true,
      inDomain: true,
    }),
  };
}

/** The workflow whose instances the record `name` answers, with the record's fields. */
export function instanceRecordOf(
  name: string,
  ctx: EnrichedBoundedContextIR,
): { readonly wf: WorkflowIR; readonly fields: readonly FieldIR[] } | undefined {
  const wf = ctx.workflows.find((w) => instanceRecordName(w.name) === name);
  const record = ctx.payloads.find((p) => p.name === name && p.kind === "response");
  return wf && record ? { wf, fields: record.fields } : undefined;
}

/** Whether the answer of an instance of `wf` depends on its caller. */
export const instanceAsksCaller = (wf: WorkflowIR, ctx: EnrichedBoundedContextIR): boolean =>
  fieldsLinkFile(
    instanceRecordOf(instanceRecordName(wf.name), ctx)?.fields ?? wf.instanceWireShape ?? [],
    ctx,
  );

/** The serialized form of `row`, an instance of `wf` as its store answers it.  `home`
 *  is the context that declares `wf`, where `ctx` pools several. */
export function instanceAnswer(
  row: string,
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  home: string,
  /** The principal it is answered to. */
  caller = `${WORK}.caller.user ?? null`,
): string {
  const asks = instanceAsksCaller(wf, ctx) ? `, ${caller}` : "";
  const served = recordsInstances(wf, ctx) ? servedArg : "";
  return instanceRecord(wf, ctx)
    ? `${ref(tsNamed(contextModules(home).recordWires, recordWireName(instanceRecordName(wf.name))))}(${instanceOnRecord(row, wf, ctx)}${asks}${served})`
    : `${ref(tsNamed(NODE_MODULES.workflowWires, instanceWireName(wf)))}(${row}${asks}${served})`;
}
