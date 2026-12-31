// The read-side access filter — which fields an API read discloses for each
// `FieldAccess` role.  A pure rule every layer reads; the
// write-side filters live beside the wire projection (`enrich/wire-projection.ts`).

import { isNeverRead as neverRead } from "../../util/field-access.js";
import type { FieldAccess, TypeIR } from "../types/loom-ir.js";

/** Any structure carrying a resolved access role.  Both `WireField`
 * and `FieldIR` satisfy this — backends choose the shape that suits
 * the call site (wire shape includes the synthetic id row; field list
 * is property-only). */
export type WithAccess = { access?: FieldAccess };

/** Fields visible in an **API read** response (HTTP/OpenAPI surfaces).
 * Excludes:
 *   - `internal` — never exposed via API; views may still render it.
 *   - `secret`   — write-only, never disclosed in any read.
 * Everything else (editable, immutable, protected, stamped, token) is included. */
export function forApiRead<T extends WithAccess>(items: readonly T[]): T[] {
  return items.filter((f) => !isNeverRead(f));
}

/** A field no read discloses. */
export const isNeverRead = (f: WithAccess): boolean => neverRead(f.access);

/** The members of a value object's one request-and-response schema: an
 *  `internal` one is in neither (phase ⑦ refuses such a value object as client
 *  input). */
export function valueObjectSchemaMembers<T extends WithAccess>(fields: readonly T[]): T[] {
  return fields.filter((f) => f.access !== "internal");
}

/** A member a client sends and no read answers (`secret`). */
export const isWriteOnly = (f: WithAccess): boolean => f.access === "secret";

/** Whether a type reaches a value-object field no read discloses
 *  (`internal` / `secret`), through optionals, collections, nested value
 *  objects and the payload records of `records`.  A value object has no
 *  response record of its own, so such a field is left off its wire wherever
 *  the value object is served (`forApiRead` over its declared fields), and a
 *  place that cannot leave it off refuses the model. */
export function reachesHiddenValueObjectField(
  t: TypeIR,
  valueObjects: readonly HiddenScopeValueObject[],
  records: readonly { name: string; fields: readonly { type: TypeIR }[] }[],
  /** Which access makes a member count. */
  hidden: (f: WithAccess) => boolean,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  switch (t.kind) {
    case "optional":
      return reachesHiddenValueObjectField(t.inner, valueObjects, records, hidden, seen);
    case "array":
      return reachesHiddenValueObjectField(t.element, valueObjects, records, hidden, seen);
    case "genericInstance":
      return reachesHiddenValueObjectField(t.arg, valueObjects, records, hidden, seen);
    case "union":
      return t.variants.some((v) =>
        reachesHiddenValueObjectField(v, valueObjects, records, hidden, seen),
      );
    case "valueobject":
    case "entity": {
      if (seen.has(t.name)) return false;
      const inner = new Set([...seen, t.name]);
      const vo = t.kind === "valueobject" ? valueObjects.find((v) => v.name === t.name) : undefined;
      if (vo?.fields.some(hidden)) return true;
      const fields = vo?.fields ?? records.find((r) => r.name === t.name)?.fields ?? [];
      return fields.some((f) =>
        reachesHiddenValueObjectField(f.type, valueObjects, records, hidden, inner),
      );
    }
    default:
      return false;
  }
}

interface HiddenScopeValueObject {
  name: string;
  fields: readonly (WithAccess & { type: TypeIR })[];
}
