// Shared `File`-primitive field detection (M-T1.2 / M-T4.6 §5.3).
//
// A `File` is a passive wire-only leaf whose bytes live in an object store;
// a File-bearing aggregate therefore constrains its host deployable (it must
// bind an `objectStore` dataSource — see `validateFileFieldObjectStorage`) and
// makes the Hono backend emit the upload/download endpoints.  Both the IR
// validator and the generator need the same "does this aggregate have a File
// field?" predicate, so it lives here (at the layer both consumers sit above),
// not duplicated per call site.

import type {
  AggregateIR,
  BoundedContextIR,
  FieldIR,
  TypeIR,
  ValueObjectIR,
} from "../types/loom-ir.js";
import { foreignValueObjects, type TypeScope } from "./reachable-types.js";

/** True iff `t` is the `File` primitive, unwrapping `T?` / `T[]` wrappers. */
export function typeIsFile(t: TypeIR): boolean {
  if (t.kind === "array") return typeIsFile(t.element);
  if (t.kind === "optional") return typeIsFile(t.inner);
  return t.kind === "primitive" && t.name === "File";
}

/** The name of the first `File`-typed field on an aggregate — scanning its
 *  declared properties and contained entity parts, and the fields of the value
 *  objects among `valueObjects` they hold — or `undefined` when it has none.
 *  Part fields surface as `<part>.<field>`, value-object fields as
 *  `<field>.<inner>`. */
export function aggregateFileField(
  agg: AggregateIR,
  valueObjects: readonly ValueObjectIR[] = [],
): string | undefined {
  const inFields = (fields: readonly FieldIR[], seen: ReadonlySet<string>): string | undefined => {
    for (const f of fields) {
      if (typeIsFile(f.type)) return f.name;
      let t = f.type;
      while (t.kind === "array" || t.kind === "optional") {
        t = t.kind === "array" ? t.element : t.inner;
      }
      if (t.kind !== "valueobject" || seen.has(t.name)) continue;
      const vo = valueObjects.find((v) => v.name === (t as { name: string }).name);
      const inner = vo && inFields(vo.fields, new Set([...seen, vo.name]));
      if (inner) return `${f.name}.${inner}`;
    }
    return undefined;
  };
  const own = inFields(agg.fields, new Set());
  if (own) return own;
  for (const part of agg.parts) {
    const inPart = inFields(part.fields, new Set());
    if (inPart) return `${part.name}.${inPart}`;
  }
  return undefined;
}

/** True iff the aggregate has any `File`-typed field. */
export function aggregateHasFileField(
  agg: AggregateIR,
  valueObjects: readonly ValueObjectIR[] = [],
): boolean {
  return aggregateFileField(agg, valueObjects) !== undefined;
}

/** The value objects an aggregate of a context may hold, declared there or in a
 *  sibling context. */
export type FileHolderContext = Pick<BoundedContextIR, "aggregates" | "valueObjects"> & {
  readonly foreignTypes?: TypeScope["foreignTypes"];
};

/** Whether `agg`, declared in `ctx`, has a `File` field of its own or in a value
 *  object it holds. */
export function holdsFiles(agg: AggregateIR, ctx: FileHolderContext): boolean {
  return aggregateHasFileField(agg, [...ctx.valueObjects, ...foreignValueObjects(ctx)]);
}
