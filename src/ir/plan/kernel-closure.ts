// What the kernel has to declare.  A declaration placed in the kernel reads
// only the kernel, so every type it names is the kernel's too: a root-level or
// foreign (published by a context hosted elsewhere) value object that names
// `X id`, or a hosted context's value object or enum, pulls that id, value
// object or enum into the kernel with it, transitively.  A context still reads
// the moved names through its own barrels, which re-export the kernel's.

import type { EnumIR, TypeIR, ValueObjectIR } from "../types/loom-ir.js";
import { namedTypes } from "./code-layout.js";

export interface KernelClosure {
  /** Value object and enum names the kernel declares. */
  readonly values: ReadonlySet<string>;
  /** Targets of the `X id` types those declarations name. */
  readonly ids: ReadonlySet<string>;
}

/** Every type position a value object's declaration spells. */
function signatureTypes(v: ValueObjectIR): TypeIR[] {
  return [
    ...v.fields.map((f) => f.type),
    ...v.derived.map((d) => d.type),
    ...v.functions.flatMap((fn) => [fn.returnType, ...fn.params.map((p) => p.type)]),
  ];
}

/** `seeds` are the names the kernel declares of itself; `pool` is every value
 *  object and enum the deployable declares. */
export function kernelClosure(
  seeds: Iterable<string>,
  pool: {
    readonly valueObjects: readonly ValueObjectIR[];
    readonly enums: readonly EnumIR[];
  },
): KernelClosure {
  const vos = new Map(pool.valueObjects.map((v) => [v.name, v]));
  const enums = new Set(pool.enums.map((e) => e.name));
  const values = new Set(seeds);
  const ids = new Set<string>();
  // A set iterates the members added while it is walked.
  for (const name of values) {
    const vo = vos.get(name);
    if (!vo) continue;
    for (const n of signatureTypes(vo).flatMap(namedTypes)) {
      // A value object signature names value objects, enums and ids only.
      if (vos.has(n) || enums.has(n)) values.add(n);
      else ids.add(n);
    }
  }
  return { values, ids };
}
