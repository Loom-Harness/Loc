// The serializer of a workflow's instance, and of a value read off its column.
//
//   export function fulfilmentInstanceWire(r: FulfilmentState) {
//     return wire({ orderRef: r.orderRef as string, rate: r.rate, shippedAt: … });
//   }
//
// Every member is named, so state the declared shape does not list never leaves.
// It takes no principal: workflow state carries no mask
// (`loom.workflow-state-mask`).  The store answers an instance in domain values,
// whether it keeps a row or folds a stream.
//
// `storedWire` is for a row read straight off a table, a read model's: its
// `money` and `decimal` are the numeric column's text and its value objects are
// their leaf columns.

import { isNumberSized, sizeOf } from "../../ir/enrich/codec.js";
import { absenceProbe } from "../../ir/plan/value-object-columns.js";
import type { BoundedContextIR, FieldIR, TypeIR, WorkflowIR } from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { forApiRead } from "../../ir/util/wire-access.js";
import { nestedKey } from "../../util/naming.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { absent, present, recordWireFunction, type ServedLines, wireType } from "./record-wire.js";
import { wireProjectionValue } from "./repository-wire-builder.js";

/** `fulfilmentInstanceWire`. */
export const instanceWireName = (wf: { name: string }): string =>
  `${DOMAIN_NAMES.ts.stem(wf.name)}InstanceWire`;

/** The serializer of `wf`'s instances, or null when it keeps none: what its instance
 *  reads answer, and a create that returns its own workflow.  `state` is the type
 *  the store declares for an instance.  The text holds import markers for
 *  `finalizeTsModule`. */
export function renderInstanceWire(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  state?: string,
  served?: ServedLines,
): string | null {
  const shape = wf.instanceWireShape;
  return shape ? recordWireFunction(instanceWireName(wf), shape, ctx, state, served) : null;
}

type FieldType = Pick<FieldIR, "name" | "type" | "optional" | "access">;
const leaves = (t: TypeIR, ctx: BoundedContextIR): readonly FieldType[] | undefined =>
  t.kind === "valueobject" ? findValueObjectInScope(ctx, t.name)?.fields : undefined;

/** The wire form of the field stored under `prop`; a value object's `internal`
 *  and `secret` fields are not on it.  `optional` is the field's own
 *  declaration.  `inOptional` says an optional value object holds it: its column
 *  is then nullable too, and set whenever that value object is present.
 *
 *  `unset` is for a table whose every column is nullable (a read model): what a
 *  required leaf holding NULL becomes.
 *
 *  The serializer it stands in has the principal in `currentUser` where the type links
 *  a file (`ir/plan/file-links.ts`). */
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
  if (t.kind === "id" || isNumeric(t)) return isWireNumber(t) ? `Number(${at})` : at;
  // A read model's file column is JSONB, which drizzle types `unknown`.
  if (t.kind === "primitive" && t.name === "File")
    return wireProjectionValue(`(${at} as ${wireType(t, ctx)})`, t, ctx, false, "currentUser");
  return wireProjectionValue(at, t, ctx, false, "currentUser");
}

const isDecimal = (t: TypeIR): boolean => t.kind === "primitive" && t.name === "decimal";
/** A `numeric` column whose value crosses the wire as a JSON number. */
const isWireNumber = (t: TypeIR): boolean =>
  isDecimal(t) || (t.kind === "primitive" && t.name === "money" && isNumberSized(sizeOf(t)));
const isNumeric = (t: TypeIR): boolean =>
  isDecimal(t) || (t.kind === "primitive" && t.name === "money");
