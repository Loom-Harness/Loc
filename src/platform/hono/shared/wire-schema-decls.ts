// The `<Name>Schema` zod declarations of an emitted node module.
//
// `zodFor` / `zodForResponse` name an enum's or value object's schema through
// `wireSchemaRef`, a reference to a name the module itself declares.  A module
// places `tsDeclSlot(wireSchemaDecls(…))` and the finalizer writes the
// declarations those references reach, so no emitter works out a second time
// which types its text named.  This file is the one place that spells either
// side.

import { ref } from "../../../generator/_imports/symbol.js";
import { type TsDeclaration, tsLocal, tsNamed } from "../../../generator/_imports/ts.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { domainTypeRef } from "../../../generator/typescript/render-module-expr.js";
import type { RefineDecimalMode } from "../../../generator/zod-refine.js";
import type { EnumIR, InvariantIR, ValueObjectIR } from "../../../ir/types/loom-ir.js";
import { isWriteOnly, valueObjectSchemaMembers } from "../../../ir/util/wire-access.js";
import { emitWireSchema, zodFor } from "./routes-builder.js";

const schemaName = (type: string): string => `${type}Schema`;

/** A reference to the schema of the enum or value object `type`. */
export function wireSchemaRef(type: string): string {
  return ref(tsLocal(schemaName(type), type));
}

/** The first type of each name: contexts pooled into one module may hold the
 *  same type twice. */
function byName<T extends { name: string }>(types: readonly T[]): T[] {
  const seen = new Map<string, T>();
  for (const t of types) if (!seen.has(t.name)) seen.set(t.name, t);
  return [...seen.values()];
}

/** `z.enum(…)` of the names of `e`: spelled out, or taken from the enum where they are
 *  more than a line holds, as the codes of `Currency` are. */
export function enumZod(e: Pick<EnumIR, "name" | "values">): string {
  const values = e.values.map((v) => JSON.stringify(v)).join(", ");
  return `z.enum(${values.length > 200 ? domainTypeRef(e.name) : `[${values}]`})`;
}

/** The schema declarations of `enums`: an enum travels as one of its names. */
export function enumSchemaDecls(enums: readonly EnumIR[]): TsDeclaration[] {
  return byName(enums).map((e) => ({
    name: schemaName(e.name),
    lines: [`const ${schemaName(e.name)} = ${enumZod(e)}.openapi("${e.name}");`],
  }));
}

/** The members of a `<Vo>Schema`.  One component serves requests and
 *  responses: a `secret` field is marked `writeOnly` (sent, never answered),
 *  and an `internal` one is in neither (phase ⑦ refuses a value object with one
 *  as client input).  `mark` spells the mark: the kit's `writeOnly()`, which a
 *  response's type reads (`answers()`), unless the module has no kit. */
export function voSchemaFields(
  vo: ValueObjectIR,
  mark = (zod: string): string => `${ref(tsNamed(NODE_MODULES.writeOnly, "writeOnly"))}(${zod})`,
): { name: string; base: string }[] {
  return valueObjectSchemaMembers(vo.fields).map((f) => ({
    name: f.name,
    base: isWriteOnly(f) ? mark(zodFor(f.type, "member")) : zodFor(f.type, "member"),
  }));
}

/** The schema declarations of `valueObjects`. */
export function valueObjectSchemaDecls(
  valueObjects: readonly ValueObjectIR[],
  opts: {
    /** How a refine computes `decimal` arithmetic, as `emitWireSchema` takes it. */
    decimal?: RefineDecimalMode;
    /** The rules a schema enforces; every invariant by default. */
    rules?: (vo: ValueObjectIR) => InvariantIR[];
  } = {},
): TsDeclaration[] {
  return byName(valueObjects).map((vo) => ({
    name: schemaName(vo.name),
    lines: emitWireSchema(
      `const ${schemaName(vo.name)}`,
      vo.name,
      voSchemaFields(vo),
      opts.rules?.(vo) ?? vo.invariants,
      new Set(voSchemaFields(vo).map((f) => f.name)),
      opts.decimal,
    ),
  }));
}

const PROVENANCE_LINEAGE = "ProvenanceLineage";

/** A reference to the lineage schema a provenanced field's carrier names. */
export function provenanceLineageRef(): string {
  return ref(tsLocal(PROVENANCE_LINEAGE));
}

/** Its declaration.  A concrete object schema: `z.unknown()` would collapse
 *  zod-openapi's response `_data` type to `never`. */
export const PROVENANCE_LINEAGE_DECL: TsDeclaration = {
  name: PROVENANCE_LINEAGE,
  lines: [
    `const ${PROVENANCE_LINEAGE} = z.object({ snapshotId: z.string(), target: z.object({ type: z.string(), field: z.string() }), inputs: z.array(z.object({ path: z.string(), value: z.unknown() })), computedValue: z.unknown() }).openapi("${PROVENANCE_LINEAGE}");`,
  ],
};
