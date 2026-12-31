// What `src/api/routes.ts` names outside itself, read off the Frontend
// Contract: the schemas the other api modules export, and a declaration for
// each enum, value object and record that none of them does.

import type { FrontendContract } from "../../ir/contract/frontend-contract.js";
import { namedTypes } from "../../ir/util/named-types.js";
import { upperFirst } from "../../util/naming.js";
import type { WalkerHome } from "../_walker/walker-model.js";
import type { FrontendField } from "./aggregate-model.js";
import { formStateDiffers, zodForResponse } from "./api-module.js";
import {
  type AggregateNames,
  componentPropTsType,
  type PropValueObject,
} from "./component-prop-type.js";
import type { RoutesModuleScope } from "./routes-module.js";
import { emitValueObjectSchema } from "./zod-schemas.js";

export function routesModuleScope(
  contract: FrontendContract,
  /** The project's files so far; its `src/api/` modules export the schemas. */
  files: ReadonlyMap<string, string>,
  listProjections: readonly string[],
  aggregates: AggregateNames,
  valueObjects: ReadonlyMap<string, PropValueObject>,
  homes: readonly WalkerHome[] = [],
): RoutesModuleScope {
  const exports = new Map<string, string>();
  for (const [path, src] of files) {
    if (!path.startsWith("src/api/")) continue;
    for (const m of src.matchAll(/^export const (\w+) =/gm)) {
      if (!exports.has(m[1]!)) exports.set(m[1]!, `./${path.slice("src/api/".length, -3)}`);
    }
  }
  const w = contract.wire;
  /** The declaration of `name` in `context`, else the first of that name. */
  const named = <T extends { name: string; context?: string }>(
    all: readonly T[],
    name: string,
    context: string | undefined,
  ): T | undefined => {
    const found = all.filter((x) => x.name === name);
    return found.find((x) => x.context === context) ?? found[0];
  };
  const object = (fields: readonly FrontendField[]): string =>
    `z.object({ ${fields.map((f) => `${f.name}: ${zodForResponse(f.type, f.optional)}`).join(", ")} })`;
  const declare = (schema: string, context: string | undefined): string | undefined => {
    if (schema.endsWith("Schema")) {
      const base = schema.slice(0, -"Schema".length);
      const e = named(w.enums, base, context);
      if (e) return `z.enum([${e.values.map((v) => JSON.stringify(v)).join(", ")}])`;
      const vo = named(w.valueObjects, base, context);
      return vo && object([...vo.fields.filter((f) => !f.writeOnly), ...vo.derived]);
    }
    const base = schema.slice(0, -"Response".length);
    const record = named(w.records, base, context) ?? named(w.records, schema, context);
    return record && object(record.fields);
  };
  /** A value object as a request sends it: what its schema takes, a write-only
   *  member included. */
  const sentValueObject = (vo: (typeof w.valueObjects)[number]): string => {
    const [first = "", ...rest] = emitValueObjectSchema({
      name: vo.name,
      fields: vo.fields.map((f) => ({
        name: f.name,
        type:
          f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type,
      })),
      invariants: vo.invariants,
    });
    return [first.replace(/^export const \w+ = /, ""), ...rest].join("\n").replace(/;$/, "");
  };
  return {
    exports,
    listSchemas: new Set(listProjections.map((p) => `${upperFirst(p)}Response`)),
    declare,
    errorRecord: (name, context) =>
      named(
        w.records.filter((r) => r.kind === "error"),
        name,
        context,
      ),
    declareRequest: (schema, context) => {
      const base = schema.replace(/Schema$/, "");
      const vo = named(w.valueObjects, base, context);
      return vo && !named(w.enums, base, context) ? sentValueObject(vo) : declare(schema, context);
    },
    sentWhole: (schema, context) => {
      const holdsWriteOnly = (name: string, seen: ReadonlySet<string>): boolean => {
        const vo = seen.has(name) ? undefined : named(w.valueObjects, name, context);
        return !!vo?.fields.some(
          (f) =>
            f.writeOnly ||
            namedTypes(f.type).some((n) => holdsWriteOnly(n, new Set([...seen, name]))),
        );
      };
      return !holdsWriteOnly(schema.replace(/Schema$/, ""), new Set());
    },
    formStateDiffers: (t, context) => {
      const home = homes.find((h) => h.name === context);
      return home !== undefined && formStateDiffers(t, home);
    },
    inputType: (t, _context, names) =>
      componentPropTsType(t, aggregates, names, valueObjects, " | null | undefined"),
  };
}
