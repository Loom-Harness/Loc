// The names an enum's shared label function and value list take in the
// generated `lib/enums.ts` (`react/enums-module.ts`), on the reference frontend
// and pack.  A page and the module it imports from both read this one map.

import { enumPool } from "../../ir/util/reachable-types.js";
import { modelTextKey } from "../../util/model-text-key.js";
import { lowerFirst, snake } from "../../util/naming.js";
import type { WalkerModel } from "./walker-model.js";

/** Where the module lands, seen from a page (`addImport` places the prefix). */
export const ENUMS_IMPORT = "../lib/enums";

export interface NamedEnum {
  /** `currencyLabel(value)` */
  readonly label: string;
  /** `CURRENCY_VALUES` */
  readonly valueList: string;
  readonly values: readonly string[];
  /** The identity key of each value's label. */
  readonly keys: readonly string[];
}

const byModel = new WeakMap<WalkerModel, ReadonlyMap<string, NamedEnum>>();

/** Every enum the ui reaches, by the identity key of its first value.  Two
 *  names that differ only in their first letter's case are numbered apart. */
export function namedEnums(model: WalkerModel): ReadonlyMap<string, NamedEnum> {
  const known = byModel.get(model);
  if (known) return known;
  const taken = new Set<string>();
  const out = new Map<string, NamedEnum>();
  for (const home of model.homes) {
    for (const { name, values } of enumPool(home)) {
      const ctx = model.modelTextOwner(name, home);
      const keys = values.map((member) =>
        modelTextKey({ ctx, type: name, facet: "value", member }),
      );
      if (keys[0] === undefined || out.has(keys[0])) continue;
      let stem = lowerFirst(name);
      for (let n = 2; taken.has(stem); n++) stem = `${lowerFirst(name)}${n}`;
      taken.add(stem);
      out.set(keys[0], {
        label: `${stem}Label`,
        valueList: `${snake(stem).toUpperCase()}_VALUES`,
        values,
        keys,
      });
    }
  }
  byModel.set(model, out);
  return out;
}
