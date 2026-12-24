// Which `sensitive(…)` values an aggregate or an event holds, at any depth: its
// own fields, those of the value objects its fields hold and those of its
// contained parts.  One list, so every rule about tagged data (who reads it, what
// a push leaves out) covers the nested ones too.

import type { ContainmentIR, EntityPartIR, FieldIR, TypeIR } from "../types/loom-ir.js";
import { type TypeScope, valueObjectPool } from "../util/reachable-types.js";

/** A `sensitive(…)` field an aggregate's value holds, at any depth. */
export interface SensitivePath {
  /** The names from the aggregate down to the tagged field (`["contact",
   *  "ssn"]`).  A list on the way adds no step: the path names the field in
   *  every element. */
  readonly path: readonly string[];
  /** The tagged field. */
  readonly field: FieldIR;
  /** The fields on the path, whose access and mask decide who reads the value.
   *  A containment has neither. */
  readonly readers: readonly FieldIR[];
  /** The value object or part that declares the tagged field; undefined when
   *  the aggregate does.  `holder` is the field of the aggregate or part the
   *  value object is read through. */
  readonly owner?:
    | { readonly kind: "part"; readonly name: string }
    | { readonly kind: "valueobject"; readonly name: string; readonly holder: string };
}

/** What an aggregate's fields resolve their value objects against. */
export type SensitiveScope = Pick<TypeScope, "valueObjects" | "siblingValueObjects">;

/** Every `sensitive(…)` field of `agg`, in declaration order: its own, those of
 *  the value objects its fields hold and those of its contained parts.  A
 *  tagged field covers all it holds, so nothing below it is listed. */
export function sensitivePaths(
  agg: {
    readonly fields: readonly FieldIR[];
    readonly contains?: readonly ContainmentIR[];
    readonly parts?: readonly EntityPartIR[];
  },
  scope: SensitiveScope,
): SensitivePath[] {
  const pool = valueObjectPool({ enums: [], ...scope });
  const out: SensitivePath[] = [];
  type At = Pick<SensitivePath, "path" | "readers" | "owner"> & {
    /** The value objects and parts entered on the way: a recursive one ends. */
    readonly entered: readonly string[];
  };
  const visit = (
    holder: { readonly fields: readonly FieldIR[]; readonly contains?: readonly ContainmentIR[] },
    at: At,
  ): void => {
    for (const f of holder.fields) {
      const path = [...at.path, f.name];
      const readers = [...at.readers, f];
      if ((f.sensitivity?.length ?? 0) > 0) {
        out.push({
          field: f,
          path,
          readers,
          ...(at.owner ? { owner: at.owner } : {}),
        });
        continue;
      }
      const name = heldValueObject(f.type);
      const vo = name === undefined ? undefined : pool.find((v) => v.name === name);
      if (vo && !at.entered.includes(vo.name)) {
        const holder = at.owner?.kind === "valueobject" ? at.owner.holder : f.name;
        const owner = { kind: "valueobject", name: vo.name, holder } as const;
        visit(vo, {
          entered: [...at.entered, vo.name],
          owner,
          path,
          readers,
        });
      }
    }
    for (const c of holder.contains ?? []) {
      const part = agg.parts?.find((p) => p.name === c.partName);
      if (!part || at.entered.includes(part.name)) continue;
      visit(part, {
        entered: [...at.entered, part.name],
        owner: { kind: "part", name: part.name },
        path: [...at.path, c.name],
        readers: at.readers,
      });
    }
  };
  visit(agg, { entered: [], path: [], readers: [] });
  return out;
}

/** The value object a field of type `t` holds, one or a list of them.  A field
 *  has no other type that holds one: the language refuses a union, a payload
 *  record and a `paged` carrier there. */
function heldValueObject(t: TypeIR): string | undefined {
  if (t.kind === "array") return heldValueObject(t.element);
  if (t.kind === "optional") return heldValueObject(t.inner);
  return t.kind === "valueobject" ? t.name : undefined;
}

/** How a message names the tagged field: `contact.ssn`. */
export function sensitivePathName(p: Pick<SensitivePath, "path">): string {
  return p.path.join(".");
}
