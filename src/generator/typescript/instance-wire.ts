// The serializer of a workflow's instance row.
//
//   export function fulfilmentInstanceWire(r: { orderRef: string; rate: string; shippedAt?: Date | null }) {
//     return wire({ orderRef: r.orderRef, rate: Number(r.rate), shippedAt: r.shippedAt == null ? null : … });
//   }
//
// Every member is named, so a column the declared shape does not list never
// leaves.  It takes no principal: workflow state carries no mask
// (`loom.workflow-state-mask`).
//
// The two kinds of workflow hand over different values.  A state-based one reads
// its STORED row, whose `money` and `decimal` are the numeric column's text and
// whose value objects are their leaf columns.  An event-sourced one folds its
// stream, so its values are in the domain form a record's are.

import { absenceProbe } from "../../ir/plan/value-object-columns.js";
import type { BoundedContextIR, FieldIR, TypeIR, WorkflowIR } from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { forApiRead } from "../../ir/util/wire-access.js";
import { nestedKey } from "../../util/naming.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { NODE_MODULES } from "./layout.js";
import { absent, present, recordWireFunction, wireType } from "./record-wire.js";
import { wireProjectionValue } from "./repository-wire-builder.js";

/** `fulfilmentInstanceWire`. */
export const instanceWireName = (wf: { name: string }): string =>
  `${DOMAIN_NAMES.ts.stem(wf.name)}InstanceWire`;

/** `fulfilmentStateWire`. */
export const stateWireName = (wf: { name: string }): string =>
  `${DOMAIN_NAMES.ts.stem(wf.name)}StateWire`;

/** The serializer of the state a body of `wf` holds, or null when it keeps none:
 *  what a create that returns its own workflow answers.  The state's values are in
 *  the domain form, whichever way the instance is stored.  `state` is the type the
 *  store declares for it. */
export function renderStateWire(
  wf: WorkflowIR,
  state: string,
  ctx: BoundedContextIR,
): string | null {
  const shape = wf.instanceWireShape;
  return shape ? recordWireFunction(stateWireName(wf), shape, ctx, state) : null;
}

/** The serializer of `wf`'s instances, or null when it keeps none.  The text
 *  holds import markers for `finalizeTsModule`. */
export function renderInstanceWire(wf: WorkflowIR, ctx: BoundedContextIR): string | null {
  const shape = wf.instanceWireShape;
  if (!shape) return null;
  const name = instanceWireName(wf);
  if (wf.eventSourced) return recordWireFunction(name, shape, ctx);
  const members = shape.flatMap((f) => storedMembers(f.name, f.type, absent(f), ctx));
  const entries = shape.map(
    (f) => `${f.name}: ${storedWire(f.name, f.type, absent(f), false, ctx)}`,
  );
  return `export function ${name}(r: { ${members.join("; ")} }) {\n  return ${ref(tsNamed(NODE_MODULES.wire, "wire"))}({ ${entries.join(", ")} });\n}`;
}

type FieldType = Pick<FieldIR, "name" | "type" | "optional" | "access">;
const leaves = (t: TypeIR, ctx: BoundedContextIR): readonly FieldType[] | undefined =>
  t.kind === "valueobject" ? findValueObjectInScope(ctx, t.name)?.fields : undefined;

/** The columns a field is read from, as members of the row's type. */
function storedMembers(
  prop: string,
  type: TypeIR,
  nullable: boolean,
  ctx: BoundedContextIR,
): string[] {
  const t = present(type);
  const inner = leaves(t, ctx);
  if (inner)
    return inner.flatMap((f) =>
      storedMembers(nestedKey(prop, f.name), f.type, nullable || absent(f), ctx),
    );
  return [nullable ? `${prop}?: ${storedType(t, ctx)} | null` : `${prop}: ${storedType(t, ctx)}`];
}

function storedType(t: TypeIR, ctx: BoundedContextIR): string {
  if (t.kind === "array") return `${storedType(present(t.element), ctx)}[]`;
  // An enum column is text to MikroORM; drizzle's narrower type fits too.
  if (t.kind === "id" || t.kind === "enum" || isNumeric(t)) return "string";
  return wireType(t, ctx);
}

/** The wire form of the field stored under `prop`; a value object's `internal`
 *  and `secret` fields are not on it.  `optional` is the field's own
 *  declaration.  `inOptional` says an optional value object holds it: its column
 *  is then nullable too, and set whenever that value object is present.
 *
 *  `unset` is for a table whose every column is nullable (a read model): what a
 *  required leaf holding NULL becomes. */
export function storedWire(
  prop: string,
  type: TypeIR,
  optional: boolean,
  inOptional: boolean,
  ctx: BoundedContextIR,
  unset?: string,
): string {
  const t = present(type);
  const inner = leaves(t, ctx);
  const at = `r.${prop}`;
  const value = inner
    ? `{ ${forApiRead(inner)
        .map(
          (f) =>
            `${f.name}: ${storedWire(nestedKey(prop, f.name), f.type, absent(f), optional || inOptional, ctx, unset)}`,
        )
        .join(", ")} }`
    : storedValue(inOptional && !optional && !unset ? `${at}!` : at, t, ctx);
  if (!optional) return inner || !unset ? value : `${at} == null ? ${unset} : ${value}`;
  const empty = inner ? absenceProbe(prop, t, ctx).map((l) => `r.${l.prop}`) : [at];
  return `${empty.map((u) => `${u} == null`).join(" && ")} ? null : ${value}`;
}

function storedValue(at: string, t: TypeIR, ctx: BoundedContextIR): string {
  if (t.kind === "array") return `${at}.map((e) => (${storedValue("e", present(t.element), ctx)}))`;
  if (t.kind === "enum") return `${at} as ${wireType(t, ctx)}`;
  // The numeric column holds money at its wire scale already.
  if (t.kind === "id" || isNumeric(t)) return isDecimal(t) ? `Number(${at})` : at;
  return wireProjectionValue(at, t, ctx, false);
}

const isDecimal = (t: TypeIR): boolean => t.kind === "primitive" && t.name === "decimal";
const isNumeric = (t: TypeIR): boolean =>
  isDecimal(t) || (t.kind === "primitive" && t.name === "money");
