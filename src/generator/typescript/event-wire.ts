// The wire form of an event's fields: a `datetime`, a `money` and a `long` spelled
// as a REST read spells them.  The browser frame and the broker envelope's `data`
// are both written through it.

import type { EnrichedBoundedContextIR, EventIR, FieldIR, TypeIR } from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { eventIdent } from "../../ir/util/view-names.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { barrel } from "./layout.js";
import { ADMITTED_ADDRESS, wireProjectionValue } from "./repository-wire-builder.js";

/** Whether a value of `t` has a wire form `JSON.stringify` does not give it:
 *  a `datetime`, a `money` or a `long`, at any depth. */
function needsEncoding(t: TypeIR, ctx: EnrichedBoundedContextIR): boolean {
  switch (t.kind) {
    case "primitive":
      return t.name === "datetime" || t.name === "money" || t.name === "long";
    case "optional":
      return needsEncoding(t.inner, ctx);
    case "array":
      return needsEncoding(t.element, ctx);
    case "genericInstance":
      return needsEncoding(t.arg, ctx);
    case "valueobject":
      return (
        findValueObjectInScope(ctx, t.name)?.fields.some((f) => needsEncoding(f.type, ctx)) ?? false
      );
    case "entity":
      return recordFields(t.name, ctx).some((f) => needsEncoding(f.type, ctx));
    // Strings already, or nothing an event field holds.  A union field keeps the
    // value it was raised with.
    case "id":
    case "enum":
    case "union":
    case "none":
    case "slot":
    case "action":
      return false;
    default: {
      const _exhaustive: never = t;
      return _exhaustive;
    }
  }
}

/** The fields of the payload record `name`, none when it names no plain record. */
function recordFields(name: string, ctx: EnrichedBoundedContextIR): readonly FieldIR[] {
  const rec = ctx.payloads.find((p) => p.name === name);
  return rec && !rec.variants ? rec.fields : [];
}

/** `expr`, a domain value of `t`, in the wire form a REST read gives it.  Whoever
 *  receives an event is not the caller of the work that raised it, so a file keeps
 *  the address that work's save wrote. */
function frameValue(
  expr: string,
  t: TypeIR,
  optional: boolean,
  ctx: EnrichedBoundedContextIR,
): string {
  if (t.kind === "optional") return frameValue(expr, t.inner, true, ctx);
  const rec = t.kind === "entity" ? recordFields(t.name, ctx) : [];
  if (rec.length === 0) return wireProjectionValue(expr, t, ctx, optional, ADMITTED_ADDRESS);
  const fields = rec.map(
    (f) => `${f.name}: ${frameValue(`${expr}.${f.name}`, f.type, !!f.optional, ctx)}`,
  );
  const built = `{ ${fields.join(", ")} }`;
  return optional ? `(${expr} == null ? null : ${built})` : built;
}

/** One `switch` arm per event of `types` with a field to encode.  A field is
 *  encoded only when present: a refetch ticket carries ids alone. */
export function eventWireEncoders(
  ctx: EnrichedBoundedContextIR,
  types: readonly string[],
  redacted: Record<string, string[]>,
  events: readonly EventIR[] = ctx.events,
  /** The record the encoded fields are written onto. */
  into = "frame",
): string[] {
  return types.flatMap((type) => {
    const fields = (events.find((e) => e.name === type)?.fields ?? []).filter(
      (f) => !redacted[type]?.includes(f.name) && needsEncoding(f.type, ctx),
    );
    if (fields.length === 0) return [];
    const writes = fields
      .map((f) => {
        const value = frameValue(`e.${f.name}`, f.type, !!f.optional, ctx);
        return `      if (e.${f.name} !== undefined) ${into}.${f.name} = ${value};`;
      })
      .join("\n");
    return [
      `    case ${JSON.stringify(type)}: {
      const e = event as Partial<${refType(tsNamed(barrel("events"), eventIdent(type)))}>;
${writes}
      break;
    }`,
    ];
  });
}
