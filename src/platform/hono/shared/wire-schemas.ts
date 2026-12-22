// The `const <Name>Schema` declarations of an emitted module, derived from the
// text that names them.
//
// `zodFor` / `zodForResponse` spell an enum or value object as `<Name>Schema`.
// The module that carries the spelling has to declare it, and everything the
// declaration itself names, before the first use.  An emitter that collects
// the types it is about to render keeps a second list beside the text; the two
// drift, and the module names a schema nothing declares (TS2304, or a
// `ReferenceError` at boot).  Reading the names back off the text leaves one
// list.

import type { RefineDecimalMode } from "../../../generator/zod-refine.js";
import type { BoundedContextIR, EnumIR, ValueObjectIR } from "../../../ir/types/loom-ir.js";
import {
  enumPool,
  orderValueObjectsByDependency,
  valueObjectPool,
} from "../../../ir/util/reachable-types.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { emitWireSchema, zodFor } from "./routes-builder.js";

const SCHEMA_NAME = /(?<![.\w$])([A-Za-z_$][\w$]*)Schema\b/g;

/** The wire-schema declarations `uses` needs, in declaration order: enums,
 *  then value objects after the ones they hold.  Throws on a `<Name>Schema`
 *  that neither the model, nor `uses` itself, nor `elsewhere` declares. */
export function declareWireSchemas(
  uses: readonly string[],
  contexts: readonly BoundedContextIR[],
  /** Schemas the module imports (`moneySchema`). */
  elsewhere: ReadonlySet<string>,
  decimal: RefineDecimalMode = "server-only",
): string[] {
  const byName = <T extends { name: string }>(items: readonly T[]): Map<string, T> => {
    const out = new Map<string, T>();
    for (const it of items) if (!out.has(it.name)) out.set(it.name, it);
    return out;
  };
  const enums = byName<EnumIR>(contexts.flatMap((c) => enumPool(c)));
  const vos = byName<ValueObjectIR>(contexts.flatMap((c) => valueObjectPool(c)));
  const text = blankTsLiterals(uses.join("\n"));
  const local = new Set([...text.matchAll(/\bconst (\w+Schema)\b/g)].map((m) => m[1]!));
  const seen = new Set<string>();
  const declared = new Map<string, string[]>();
  const visit = (body: string): void => {
    for (const [, name] of body.matchAll(SCHEMA_NAME)) {
      if (seen.has(name!) || local.has(`${name}Schema`) || elsewhere.has(`${name}Schema`)) continue;
      seen.add(name!);
      const e = enums.get(name!);
      const vo = vos.get(name!);
      if (e) {
        const values = e.values.map((v) => `"${v}"`).join(", ");
        declared.set(name!, [`const ${name}Schema = z.enum([${values}]).openapi("${name}");`]);
      } else if (vo) {
        const lines = emitWireSchema(
          `const ${name}Schema`,
          name!,
          vo.fields.map((f) => ({ name: f.name, base: zodFor(f.type) })),
          vo.invariants,
          new Set(vo.fields.map((f) => f.name)),
          decimal,
        );
        declared.set(name!, lines);
        visit(blankTsLiterals(lines.join("\n")));
      } else {
        throw new Error(`emitted module names '${name}Schema', which nothing declares`);
      }
    }
  };
  visit(text);
  return [
    ...[...enums.values()].filter((e) => declared.has(e.name)),
    ...orderValueObjectsByDependency([...vos.values()].filter((v) => declared.has(v.name))),
  ].flatMap((d) => declared.get(d.name)!);
}
