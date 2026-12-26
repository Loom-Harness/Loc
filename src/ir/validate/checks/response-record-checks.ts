// A declared `response <Agg>Response` / `<Part>Response` record is the read
// contract of its aggregate or part: every response DTO and serializer renders
// its rows (`responseWireFor`), projecting each field from the entity member of
// the same name.  So each record field must name a member the read wire can
// carry — a field that is not `internal` / `secret`, a containment (typed
// `<Part>Response`), or a `derived` — with the member's type.  A field that
// names nothing, or names it with another type, would describe a response the
// serializer cannot produce.  A `response <W>Instance` record holds a workflow's
// instance to the same rule against its state; a hidden state field it names is
// refused as `loom.mask-row-field`.

import { diagMessage } from "../../../diagnostics/messages.js";
import { instanceRecordName } from "../../../util/instance-record.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EntityPartIR,
  TypeIR,
  WorkflowIR,
} from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** What a record field must carry, or a reason it cannot appear. */
type Expected = { type: TypeIR; optional: boolean } | "unreadable" | undefined;

/** The record type a member of `ent` must carry, or a reason it cannot appear. */
function expectedType(ent: AggregateIR | EntityPartIR, name: string): Expected {
  const c = ent.contains.find((x) => x.name === name);
  if (c) {
    const el: TypeIR = { kind: "entity", name: `${c.partName}Response`, declKind: "response" };
    if (c.collection) return { type: { kind: "array", element: el }, optional: false };
    return c.optional
      ? { type: { kind: "optional", inner: el }, optional: true }
      : { type: el, optional: false };
  }
  const d = ent.derived.find((x) => x.name === name && x.name !== "inspect");
  if (d) return { type: d.type, optional: d.type.kind === "optional" };
  const f = ent.fields.find((x) => x.name === name);
  if (!f) return undefined;
  if (f.access === "internal" || f.access === "secret") return "unreadable";
  return { type: f.type, optional: f.optional };
}

/** A type's shape, ignoring how a reference to it was resolved and whether it
 *  is `unchecked` (the wire carries the same id either way). */
function shape(t: TypeIR): string {
  return JSON.stringify(t, (k, v) =>
    k === "declKind" || k === "origin" || k === "unchecked" ? undefined : v,
  );
}

function check(
  ctx: BoundedContextIR,
  owner: {
    readonly name: string;
    readonly record: string;
    readonly expected: (field: string) => Expected;
    readonly kind: "entity" | "workflow";
  },
  diags: LoomDiagnostic[],
): void {
  const record = ctx.payloads.find((p) => p.kind === "response" && p.name === owner.record);
  for (const f of record?.fields ?? []) {
    const want = owner.expected(f.name);
    const where = { source: `${ctx.name}/${owner.record}`, origin: f.origin };
    if (want === undefined || want === "unreadable") {
      diags.push({
        severity: "error",
        code: "loom.payload-response-field",
        message:
          owner.kind === "workflow"
            ? diagMessage("loom.payload-response-field#state", {
                record: owner.record,
                field: f.name,
                entity: owner.name,
              })
            : diagMessage("loom.payload-response-field#unknown", {
                record: owner.record,
                field: f.name,
                entity: owner.name,
              }),
        ...where,
      });
      continue;
    }
    if (shape(want.type) !== shape(f.type) || want.optional !== f.optional)
      diags.push({
        severity: "error",
        code: "loom.payload-response-field",
        message: diagMessage("loom.payload-response-field#type", {
          record: owner.record,
          field: f.name,
          entity: owner.name,
        }),
        ...where,
      });
  }
}

function checkEntity(
  ctx: BoundedContextIR,
  ent: AggregateIR | EntityPartIR,
  diags: LoomDiagnostic[],
): void {
  check(
    ctx,
    {
      name: ent.name,
      record: `${ent.name}Response`,
      expected: (field) => expectedType(ent, field),
      kind: "entity",
    },
    diags,
  );
}

function checkInstance(ctx: BoundedContextIR, wf: WorkflowIR, diags: LoomDiagnostic[]): void {
  check(
    ctx,
    {
      name: wf.name,
      record: instanceRecordName(wf.name),
      expected: (field) => wf.stateFields?.find((f) => f.name === field),
      kind: "workflow",
    },
    diags,
  );
}

export function validateResponseRecords(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const agg of ctx.aggregates) {
    checkEntity(ctx, agg, diags);
    for (const part of agg.parts) checkEntity(ctx, part, diags);
  }
  for (const wf of ctx.workflows) checkInstance(ctx, wf, diags);
}
