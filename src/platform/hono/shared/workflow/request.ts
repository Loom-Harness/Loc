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
import {
  commandCreateResult,
  commandStarts,
  emitsCommandRoute,
} from "../../../../ir/util/workflow-command-route.js";
import { dedupeByName } from "../../../../util/dedupe.js";
import { bodyZod, recordFieldSeeds } from "../record-body.js";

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

/** Value objects referenced by any workflow's parameters.  Same
 *  shape as `routes-builder.collectUsedValueObjects` but scoped to
 *  workflow params instead of aggregate-level surfaces.  Used to
 *  decide which `<Vo>Schema` declarations the workflows file needs
 *  to emit so its request schemas don't reference undefined names. */
/** Type seeds named on the context's workflow surface.  Two emission sites
 *  reference `<Vo>Schema` / `<Enum>Schema` names in this file, so both have to
 *  seed the collector or the reference resolves to nothing:
 *
 *    1. the per-workflow REQUEST schema  — `zodFor(p.type)` over `wf.params`;
 *    2. the per-workflow INSTANCE RESPONSE schema (`emitInstanceResponseSchemas`)
 *       — `zodForResponse(f.type)` over `wf.instanceWireShape`, the persisted
 *       correlation-state row.
 *
 *  (2) was missing, so a workflow whose STATE carries an enum (`claimState:
 *  ClaimState`) emitted `claimState: ClaimStateSchema` with `ClaimStateSchema`
 *  declared nowhere in the tree — TS2304 (#2864 D4).  The id-source row is the
 *  correlation token, emitted as a bare `z.string()`, so it names no schema and
 *  is not seeded: over-seeding would emit an unused `const` and trip the
 *  generated-code Biome gate.
 *
 *  The schema collectors take the transitive closure of these through value
 *  objects' own fields (see `collectReachableTypes`) so a `<Vo>Schema` body
 *  never references an undeclared `<Enum>Schema`. */
export function* workflowSchemaSeeds(ctx: BoundedContextIR): Generator<TypeIR> {
  for (const wf of ctx.workflows) {
    for (const p of workflowRequestParams(wf, ctx)) yield p.type;
    for (const start of commandStarts(wf)) {
      if (start.beside) for (const p of workflowRequestParams(start.wf, ctx)) yield p.type;
    }
    for (const f of wf.instanceWireShape ?? []) {
      if (f.source !== "id") yield f.type;
    }
  }
  // A payload param's own `<Payload>Response` schema body references the
  // schema of each of ITS fields, and a payload is not a value object, so
  // `collectReachableTypes` does not descend into it.  Seeding the fields
  // directly keeps a payload holding a VO / enum from emitting a schema whose
  // body names an undeclared `<Vo>Schema`.
  for (const pl of requestPayloads(ctx)) {
    for (const f of pl.fields) yield f.type;
  }
  for (const u of requestUnions(ctx)) yield* recordFieldSeeds(u, ctx);
  // A workflow's declared result publishes its variants' fields in the same
  // file (`opUnionResponses`), a value object among them.
  for (const { wf } of ctx.workflows.flatMap(commandStarts)) {
    const t = commandCreateResult(wf)?.type;
    if (!t) continue;
    yield t;
    for (const v of t.kind === "union" ? t.variants : [t]) {
      if (v.kind !== "entity") continue;
      const pl = ctx.payloads.find((p) => p.name === v.name);
      for (const f of pl?.fields ?? []) yield f.type;
    }
  }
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
