// The request side of a workflow route: parameter schemas and the types they reach.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsLocal } from "../../../../generator/_imports/ts.js";
import {
  recordPayloadOf,
  workflowParamPayloads,
} from "../../../../generator/_payload/workflow-param-payloads.js";
import { workflowRequestParams } from "../../../../ir/plan/workflow-request.js";
import type { BoundedContextIR, PayloadIR, TypeIR } from "../../../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../../../ir/types/wire-types.js";
import { wholeRecord } from "../../../../ir/util/request-record.js";
import { commandStarts, emitsCommandRoute } from "../../../../ir/util/workflow-command-route.js";
import { dedupeByName } from "../../../../util/dedupe.js";
import { bodyZod } from "../record-body.js";

/** The schema constant of a record payload a workflow takes. */
export const payloadSchemaName = (payload: string): string => `${payload}Response`;

/** Request-side zod for a workflow PARAMETER.  Identical to `zodFor` except
 *  for a declared record payload, whose leaf is an `entity` TypeIR that
 *  `zodFor` renders as `z.unknown()` — the shape it uses for a containment
 *  part, which is never a request-body leaf.  A payload param IS one
 *  (`create(c: FileClaim)`), so it resolves to the `<Payload>Response` schema
 *  emitted alongside the request record instead of dropping the contract
 *  (#2864 D7/T2).  Mirrors `routes-builder.zodForResponseField`, which makes
 *  the same declared-payload exception on the response side. */
export function zodForWorkflowParam(t: TypeIR, ctx: BoundedContextIR): string {
  const pl = recordPayloadOf(t, ctx);
  // A named union is its tagged wire, declared by `recordSchemaDecl`.
  if (!pl) return bodyZod(t, ctx);
  const info = wireTypeInfo(t, "request");
  let z = ref(tsLocal(payloadSchemaName(pl.name)));
  if (info.isCollection) z = `z.array(${z})`;
  // A payload schema is a named component: wrapped, so `null` stays off it.
  if (info.isNullable) z = info.isCollection ? `${z}.nullish()` : `z.lazy(() => ${z}).nullish()`;
  return z;
}

/** The record payloads a workflow's request body names: the ones a flat record
 *  start spreads into its own fields are not among them. */
export function requestPayloads(ctx: BoundedContextIR): PayloadIR[] {
  const named = new Set<string>();
  for (const { wf } of ctx.workflows.flatMap(commandStarts)) {
    for (const p of workflowRequestParams(wf, ctx)) {
      const pl = recordPayloadOf(p.type, ctx);
      if (pl) named.add(pl.name);
    }
  }
  // A root-level record is every hosted context's: one declaration.
  return dedupeByName(workflowParamPayloads(ctx).filter((pl) => named.has(pl.name)));
}

/** The named unions a workflow's request body carries whole, once each. */
export function requestUnions(ctx: BoundedContextIR): PayloadIR[] {
  return dedupeByName(
    ctx.workflows
      .filter(emitsCommandRoute)
      .flatMap((wf) => workflowRequestParams(wf, ctx))
      .flatMap((p) => wholeRecord(p.type, ctx) ?? [])
      .filter((r) => r.variants),
  );
}
