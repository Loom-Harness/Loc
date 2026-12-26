// The request schema of a transport record a routed handler takes whole.  The
// component is the one the reference OpenAPI names (`<Record>Response`), and a
// named union is the tagged `type` wire (`_payload/union-wire.ts`).

import { ref } from "../../../generator/_imports/symbol.js";
import { type TsDeclaration, tsLocal } from "../../../generator/_imports/ts.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type { BoundedContextIR, PayloadIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { wholeRecordName } from "../../../ir/util/request-record.js";
import { zodFor } from "./routes-builder.js";

/** The local schema constant of record `name`. */
const recordSchemaName = (name: string): string => `${name}Body`;

/** `zodFor`, with a whole record validated by its declared schema. */
export function bodyZod(t: TypeIR, ctx: BoundedContextIR): string {
  const name = wholeRecordName(t, ctx);
  return name === undefined
    ? zodFor(t)
    : zodFor(t).replace("z.unknown()", ref(tsLocal(recordSchemaName(name))));
}

/** The field types a record's schema names: its own, or each union arm's. */
export function recordFieldSeeds(record: PayloadIR, ctx: BoundedContextIR): TypeIR[] {
  if (!record.variants) return record.fields.map((f) => f.type);
  return record.variants.flatMap((v) => {
    const arm = variantRecord(v, ctx);
    if (arm) return arm.map((f) => f.type);
    return v.kind === "none" ? [] : [v];
  });
}

/** The fields of a record-shaped union variant, undefined for a scalar. */
function variantRecord(
  v: TypeIR,
  ctx: BoundedContextIR,
): { name: string; type: TypeIR }[] | undefined {
  if (v.kind === "valueobject") return ctx.valueObjects.find((x) => x.name === v.name)?.fields;
  if (v.kind === "entity") return ctx.payloads.find((x) => x.name === v.name)?.fields;
  return undefined;
}

/** The declaration of record `record`'s schema, for a module that places it
 *  through `tsDeclSlot`. */
export const recordSchema = (record: PayloadIR, ctx: BoundedContextIR): TsDeclaration => ({
  name: recordSchemaName(record.name),
  lines: [recordSchemaDecl(record, ctx)],
});

/** `const <Record>Body = …` — declared after the enum and value-object schemas
 *  it names. */
export function recordSchemaDecl(record: PayloadIR, ctx: BoundedContextIR): string {
  const prop = (f: { name: string; type: TypeIR }): string => `${f.name}: ${zodFor(f.type)}`;
  const component = `.openapi("${record.name}Response")`;
  const name = recordSchemaName(record.name);
  if (!record.variants)
    return `const ${name} = z.object({ ${record.fields.map(prop).join(", ")} })${component};`;
  const arms = record.variants.map((v) => {
    const fields = variantRecord(v, ctx)?.map(prop);
    const data = fields ?? (v.kind === "none" ? [] : [`value: ${zodFor(v)}`]);
    return `z.object({ ${[`type: z.literal(${JSON.stringify(variantTag(v))})`, ...data].join(", ")} })`;
  });
  return `const ${name} = z.discriminatedUnion("type", [${arms.join(", ")}])${component};`;
}
