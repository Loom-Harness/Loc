// A domain value read back from JSON a generated body stored: a workflow run's
// saved inputs, an event a run raised, the result of a send to another database.

import { numericEncode } from "../../../generator/_numeric/target.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import {
  domainTypeRef,
  renderModuleType,
} from "../../../generator/typescript/render-module-expr.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type { BoundedContextIR, TypeIR } from "../../../ir/types/loom-ir.js";

/** True when a value of type `t` is not its own JSON: it holds an instant, a
 *  money amount or a value object. */
export function needsRevival(t: TypeIR, contexts: readonly BoundedContextIR[]): boolean {
  switch (t.kind) {
    case "primitive":
      return t.name === "datetime" || t.name === "money";
    case "optional":
      return needsRevival(t.inner, contexts);
    case "array":
      return needsRevival(t.element, contexts);
    case "valueobject":
      return true;
    case "entity": {
      const rec = contexts.flatMap((c) => c.payloads).find((p) => p.name === t.name);
      return (
        !!rec &&
        (rec.variants ?? rec.fields.map((f) => f.type)).some((x) => needsRevival(x, contexts))
      );
    }
    case "union":
      return t.variants.some((v) => needsRevival(v, contexts));
    case "id":
    case "enum":
    case "genericInstance":
    case "none":
    case "slot":
    case "action":
      return false;
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** `at`, an answered value whose type the compiler knows, as the domain value of type
 *  `t`: what `reviveTs` does for stored JSON, with nothing to assert.  `at` itself where the
 *  two are one. */
export function answeredValue(t: TypeIR, at: string, ctx: BoundedContextIR): string {
  switch (t.kind) {
    case "primitive":
      if (t.name === "money") return numericEncode(TS_NUMERIC, "money", "repo-read", at);
      return t.name === "datetime" ? `new Date(${at})` : at;
    case "id":
      return `${T.Ids}.${t.targetName}Id(${at})`;
    case "optional": {
      const value = answeredValue(t.inner, at, ctx);
      return value === at ? at : `(${at} == null ? null : ${value})`;
    }
    case "array": {
      const element = answeredValue(t.element, "__v", ctx);
      return element === "__v" ? at : `${at}.map((__v) => ${element})`;
    }
    case "valueobject": {
      const vo = ctx.valueObjects.find((v) => v.name === t.name);
      if (!vo) return at;
      const args = vo.fields.map((f) =>
        answeredValue(
          f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type,
          `${at}.${f.name}`,
          ctx,
        ),
      );
      return `new ${domainTypeRef(t.name)}(${args.join(", ")})`;
    }
    case "enum":
    case "entity":
    case "genericInstance":
    case "union":
    case "none":
    case "slot":
    case "action":
      return at;
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** `json` (a value read back from JSON the body stored) as the value of type
 *  `t`: a datetime and a money amount are rebuilt from their JSON text, a value
 *  object through its constructor, a record field by field; the rest are the
 *  JSON value itself. */
export function reviveTs(t: TypeIR, json: string, contexts: readonly BoundedContextIR[]): string {
  switch (t.kind) {
    case "primitive":
      if (t.name === "datetime") return `new Date(${json} as string)`;
      if (t.name === "money")
        return numericEncode(TS_NUMERIC, "money", "repo-read", `(${json} as string)`);
      return `${json} as ${renderModuleType(t)}`;
    case "optional":
      return `(${json} == null ? null : ${reviveTs(t.inner, json, contexts)})`;
    case "array": {
      const element = reviveTs(t.element, "__v", contexts);
      // An object literal as an arrow's body needs its parentheses.
      return `(${json} as unknown[]).map((__v) => ${element.startsWith("{") ? `(${element})` : element})`;
    }
    case "valueobject": {
      const vo = contexts.flatMap((c) => c.valueObjects).find((v) => v.name === t.name);
      if (!vo) return `${json} as ${renderModuleType(t)}`;
      const o = `(${json} as Record<string, unknown>)`;
      return `new ${domainTypeRef(t.name)}(${vo.fields.map((f) => reviveTs(f.optional ? { kind: "optional", inner: f.type } : f.type, `${o}[${JSON.stringify(f.name)}]`, contexts)).join(", ")})`;
    }
    case "entity": {
      const rec = contexts.flatMap((c) => c.payloads).find((p) => p.name === t.name);
      if (!rec || rec.variants) return `${json} as ${renderModuleType(t)}`;
      // A response masks: a required field of it is `null` for some callers.
      const masks = rec.kind === "response";
      return reviveRecordTs(
        masks ? rec.fields.map((f) => ({ ...f, optional: true })) : rec.fields,
        json,
        contexts,
      );
    }
    case "union": {
      // The tagged value: each arm revived by its own type, its tag kept.
      const tag = `(${json} as { type: string }).type`;
      const arms = t.variants.flatMap((v) => {
        if (!needsRevival(v, contexts)) return [];
        const is = `${tag} === ${JSON.stringify(variantTag(v))}`;
        const type = `type: ${JSON.stringify(variantTag(v))}`;
        const value =
          v.kind === "entity"
            ? `{ ...${reviveTs(v, json, contexts)}, ${type} }`
            : v.kind === "valueobject"
              ? `Object.assign(${reviveTs(v, json, contexts)}, { ${type} })`
              : `{ ${type}, value: ${reviveTs(v, `(${json} as { value: unknown }).value`, contexts)} }`;
        return [`${is} ? ${value} : `];
      });
      return `(${arms.join("")}${json})`;
    }
    case "id":
    case "enum":
    case "genericInstance":
    case "none":
    case "slot":
    case "action":
      return `${json} as ${renderModuleType(t)}`;
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** `json` as a record of `fields`, each revived by its type. */
function reviveRecordTs(
  fields: readonly { name: string; type: TypeIR; optional: boolean }[],
  json: string,
  contexts: readonly BoundedContextIR[],
): string {
  const o = `(${json} as Record<string, unknown>)`;
  const entries = fields.map((f) => {
    const t: TypeIR =
      f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type;
    return `${f.name}: ${reviveTs(t, `${o}[${JSON.stringify(f.name)}]`, contexts)}`;
  });
  return `{ ${entries.join(", ")} }`;
}
