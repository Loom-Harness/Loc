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
import { absent, present, recordWireName } from "../../../generator/typescript/record-wire.js";
import { domainTypeRef } from "../../../generator/typescript/render-module-expr.js";
import {
  hydrateFieldExpr,
  storedUnlikeDomain,
} from "../../../generator/typescript/repository-find-hydrate.js";
import { servesDerivedRoute } from "../../../ir/plan/derived-surface.js";
import type { BoundedContextIR, FieldIR, TypeIR, WorkflowIR } from "../../../ir/types/loom-ir.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { instanceRecordName } from "../../../util/instance-record.js";
import { snake } from "../../../util/naming.js";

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
  const fields = (wf.stateFields ?? []).flatMap((f) => {
    if (storedUnlikeDomain(f.type, ctx)) return [];
    const value = hydrateFieldExpr(f, row, ctx, false, domainTypeRef);
    return value === `${row}.${f.name}` ? [] : [`${f.name}: ${value}`];
  });
  return fields.length === 0 ? row : `{ ...${row}, ${fields.join(", ")} }`;
}

/** The serialized form of `row`, an instance of `wf` as its store answers it.  `home`
 *  is the context that declares `wf`, where `ctx` pools several. */
export function instanceAnswer(
  row: string,
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  home: string,
): string {
  return instanceRecord(wf, ctx)
    ? `${ref(tsNamed(contextModules(home).recordWires, recordWireName(instanceRecordName(wf.name))))}(${instanceInBody(row, wf, ctx)})`
    : `${ref(tsNamed(NODE_MODULES.workflowWires, instanceWireName(wf)))}(${row})`;
}
