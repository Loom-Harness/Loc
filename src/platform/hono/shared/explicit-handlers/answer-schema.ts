// The schema of the value a route answers: one spelling per type, the shapes the
// reference document (`src/system/openapi.ts`) declares.  It follows `answerWire`,
// which serializes the same types, so a type that can be answered has a schema.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import {
  discriminatedUnionZod,
  type UnionMemberField,
  unionMemberObjects,
  unionMembers,
} from "../../../../generator/_payload/union-wire.js";
import { SCHEMA_NAMES } from "../../../../generator/_symbols/plan.js";
import { nullishZod } from "../../../../generator/typescript/codec-spelling.js";
import { NODE_MODULES } from "../../../../generator/typescript/layout.js";
import {
  type EnrichedBoundedContextIR,
  isPayloadDeclKind,
  isQueryTimeProjection,
  type TypeIR,
} from "../../../../ir/types/loom-ir.js";
import { normalizeHandlerReturn } from "../../../../ir/util/handler-contracts.js";
import { projectionRowSchemaName } from "../projection-builder.js";
import { queryProjectionRowSchemaName } from "../projection-query-routes-builder.js";
import { RESPONSE_UUID, zodForResponse } from "../routes-builder.js";
import { entityResponseRef } from "./responses.js";

type EntityType = Extract<TypeIR, { kind: "entity" }>;

/** The zod of a route's 200 for a result of type `t`. */
export function answerZod(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  switch (t.kind) {
    case "primitive":
    case "id":
    case "enum":
    case "valueobject":
      return zodForResponse(t, false, entityResponseRef(ctx));
    case "optional":
      return absentZod(t.inner, ctx);
    case "array":
      return `z.array(${answerZod(t.element, ctx)})`;
    case "genericInstance":
      switch (t.ctor) {
        case "paged":
          return `z.object({ items: z.array(${answerZod(t.arg, ctx)}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() })`;
        case "provenanced":
          return zodForResponse(t, false, entityResponseRef(ctx));
        default: {
          const unreachable: never = t.ctor;
          return unreachable;
        }
      }
    case "union":
      return unionZod(t.variants, ctx);
    case "entity":
      return isPayloadDeclKind(t.declKind) ? recordZod(t, ctx) : rowZod(t, ctx);
    case "none":
    case "slot":
    case "action":
      throw new Error(`internal: a route cannot answer '${t.kind}'`);
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** `t` or null.  A registered schema is wrapped: `.nullish()` on it would make the
 *  shared component nullable wherever else it is named. */
function absentZod(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  const zod = answerZod(t, ctx);
  return t.kind === "entity" && !zod.startsWith("z.") ? absentComponent(zod) : nullishZod(zod);
}

/** The registered schema `component`, or null. */
export const absentComponent = (component: string): string =>
  `z.lazy(() => ${component}).nullish()`;

/** The arms a success answers with; an `error` variant leaves as a problem. */
function unionZod(variants: readonly TypeIR[], ctx: EnrichedBoundedContextIR): string {
  const arms = variants.filter((v) => !(v.kind === "entity" && v.declKind === "error"));
  const field = (f: UnionMemberField): string =>
    f.isId ? RESPONSE_UUID : f.optional ? absentZod(present(f.type), ctx) : answerZod(f.type, ctx);
  return discriminatedUnionZod(
    unionMemberObjects(unionMembers([...arms], ctx), field, (t) => answerZod(t, ctx)),
  );
}

const present = (t: TypeIR): TypeIR => (t.kind === "optional" ? t.inner : t);

/** A declared record: the entity whose `<Entity>Response` it is, its variants, or
 *  its own fields. */
function recordZod(t: EntityType, ctx: EnrichedBoundedContextIR): string {
  const own = normalizeHandlerReturn(t, ctx);
  if (own?.kind === "entity" && !isPayloadDeclKind(own.declKind)) return rowZod(own, ctx);
  const record = ctx.payloads.find((p) => p.name === t.name);
  if (!record) throw new Error(`internal: a route answers unknown record '${t.name}'`);
  if (record.variants) return unionZod(record.variants, ctx);
  const fields = record.fields.map((f) => {
    const optional = f.optional || f.type.kind === "optional";
    return `${f.name}: ${optional ? absentZod(present(f.type), ctx) : answerZod(f.type, ctx)}`;
  });
  return `z.object({ ${fields.join(", ")} })`;
}

/** A stored or projected row, by the schema its own module declares. */
function rowZod(t: EntityType, ctx: EnrichedBoundedContextIR): string {
  switch (t.declKind) {
    case "aggregate":
    case "part":
      return entityResponseRef(ctx)(t.name);
    case "workflow":
      return ref(tsNamed(NODE_MODULES.workflows, SCHEMA_NAMES.instanceResponse(t.name)));
    case "projection": {
      const p = ctx.projections.find((x) => x.name === t.name);
      return p && isQueryTimeProjection(p)
        ? ref(tsNamed(NODE_MODULES.queryProjections, queryProjectionRowSchemaName(t)))
        : ref(tsNamed(NODE_MODULES.projections, projectionRowSchemaName(t)));
    }
    default:
      throw new Error(`internal: a route cannot answer ${t.declKind} '${t.name}'`);
  }
}
