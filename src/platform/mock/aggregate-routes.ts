// ---------------------------------------------------------------------------
// The mock's per-aggregate module, `http/<agg>.routes.ts`.
//
// It declares the aggregate's request and response components, from the Hono
// builders' own text helpers, and the store's model of its rows.  The routes
// that serve them are the api's written ones (`surface-routes.ts`); this
// module's router registers none.
// ---------------------------------------------------------------------------

import { isServerSourcedDefault } from "../../generator/_frontend/server-default.js";
import { ref } from "../../generator/_imports/symbol.js";
import { refType, tsDeclSlot, tsImportSlot, tsNamed } from "../../generator/_imports/ts.js";
import { requestComponentNamer } from "../../generator/_openapi/request-component-names.js";
import { SCHEMA_NAMES } from "../../generator/_symbols/plan.js";
import { NODE_MODULES } from "../../generator/typescript/layout.js";
import { takeSingleFieldChain } from "../../generator/zod-refine.js";
import { createInputFields, wireCreateDefault } from "../../ir/enrich/wire-projection.js";
import { pagedReturn } from "../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  InvariantIR,
  OperationIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../ir/types/wire-types.js";
import { emitsRestCreate } from "../../ir/util/canonical-lifecycle.js";
import { partsChildrenFirst } from "../../ir/util/containment-parent.js";
import { isMergePatchUpdate } from "../../ir/util/merge-patch.js";
import { enumPool, valueObjectPool } from "../../ir/util/reachable-types.js";
import { lines } from "../../util/code-builder.js";
import { lowerFirst } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import {
  emitResponseDtoSchema,
  emitWireSchema,
  preconditionsAsInvariants,
  RESPONSE_UUID,
  wireDefaultLiteral,
  zodFor,
  zodForResponse,
} from "../hono/shared/routes-builder.js";
import {
  enumSchemaDecls,
  PROVENANCE_LINEAGE_DECL,
  valueObjectSchemaDecls,
} from "../hono/shared/wire-schema-decls.js";
import { labelField, wireSpecs } from "./shape.js";

/** `http/mock-runtime.ts`. */
const MOCK_RUNTIME = "~/http/mock-runtime";
const runtime = (name: string): string => ref(tsNamed(MOCK_RUNTIME, name));
const problem = (name: string): string => ref(tsNamed(NODE_MODULES.problemDetails, name));

/** The names a router imports from the project's own runtime. */
const MOCK = {
  AggregateModel: refType(tsNamed(MOCK_RUNTIME, "AggregateModel")),
  MockStore: refType(tsNamed(MOCK_RUNTIME, "MockStore")),
  versionConflict: runtime("versionConflict"),
  newApp: problem("newApp"),
  parseIfMatch: problem("parseIfMatch"),
};

/** The wire rules a mock request schema keeps: the single-field bounds the
 *  node backend folds into each field's own zod chain (so the published
 *  `minLength` / `pattern` agree).  A cross-field rule is the domain's, and
 *  the mock runs no domain rule. */
export function singleFieldRules(
  invariants: readonly InvariantIR[],
  available: ReadonlySet<string>,
): InvariantIR[] {
  return invariants.filter((inv) => !inv.message && takeSingleFieldChain(inv, { available }));
}

interface CreateField {
  name: string;
  type: TypeIR;
  default?: ExprIR;
}

function createFields(agg: EnrichedAggregateIR): CreateField[] {
  const esCreate = agg.persistedAs === "eventLog" ? agg.creates?.[0] : undefined;
  return esCreate
    ? esCreate.params.map((p) => ({ name: p.name, type: p.type }))
    : createInputFields(agg).map((f) => ({
        name: f.name,
        type: f.type,
        default: wireCreateDefault(f),
      }));
}

function createRequestLines(agg: EnrichedAggregateIR, reqName: string): string[] {
  const fields = createFields(agg);
  const names = new Set(fields.map((f) => f.name));
  return [
    ...emitWireSchema(
      `export const ${reqName}`,
      reqName,
      fields.map((f) => {
        const d = f.default;
        const serverSourced = d !== undefined && isServerSourcedDefault(d);
        const info = wireTypeInfo(f.type, "request");
        const plainBool =
          info.refKind === "primitive" &&
          info.primitive === "bool" &&
          !info.isNullable &&
          !info.isCollection;
        return {
          name: f.name,
          base:
            plainBool && d !== undefined && !serverSourced
              ? "z.boolean()"
              : zodFor(f.type, "create-body"),
          default: d && !serverSourced ? wireDefaultLiteral(d) : undefined,
          optional: serverSourced || undefined,
        };
      }),
      singleFieldRules(agg.invariants, names),
      names,
    ),
    `export const Create${agg.name}Response = z.object({ id: ${RESPONSE_UUID} }).openapi("Create${agg.name}Response");`,
  ];
}

function operationRequestLines(
  agg: EnrichedAggregateIR,
  op: OperationIR,
  reqName: string,
): string[] {
  const mergePatch = isMergePatchUpdate(op);
  const names = new Set(op.params.map((p) => p.name));
  return emitWireSchema(
    `export const ${reqName}`,
    reqName,
    op.params.map((p) => ({
      name: p.name,
      base: zodFor(p.type),
      optional: mergePatch && p.type.kind !== "optional",
    })),
    singleFieldRules([...agg.invariants, ...preconditionsAsInvariants(op)], names),
    names,
    "server-only",
    mergePatch,
  );
}

/** The `If-Match` precondition lines of a write whose contract reads it. */
export function ifMatchLines(agg: string, token: string, pad: string): string[] {
  return [
    `${pad}const expected = ${MOCK.parseIfMatch}(c.req.header("if-match"), row.${token} as number);`,
    `${pad}if (expected !== row.${token}) return ${MOCK.versionConflict}(c, ${JSON.stringify(agg)}, id);`,
  ];
}

export interface MockAggregateRouter {
  /** `http/<agg>.routes.ts`. */
  path: string;
  content: string;
  /** The exported router factory and the segment it mounts under. */
  fn: string;
  segment: string;
}

/** One aggregate's router file. */
export function buildMockRoutesFile(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): MockAggregateRouter {
  const tag = routeSegmentFor(agg.name);
  const A = JSON.stringify(agg.name);
  const reqNameFor = requestComponentNamer(ctx);
  const token = agg.fields.find((f) => f.access === "token")?.name;

  const schemas: string[] = [];
  // The request and response components the explicit routes name, declared
  // whether or not a derived route also serves the slot.
  if (emitsRestCreate(agg)) {
    schemas.push(...createRequestLines(agg, reqNameFor({ kind: "create", aggregate: agg.name })));
  }
  for (const op of agg.operations.filter((o) => o.visibility === "public")) {
    schemas.push(
      ...operationRequestLines(
        agg,
        op,
        reqNameFor({ kind: "operation", aggregate: agg.name, operation: op.name }),
      ),
    );
  }
  for (const part of partsChildrenFirst(agg.parts))
    schemas.push(...emitResponseDtoSchema(part, ctx));
  schemas.push(...emitResponseDtoSchema(agg, ctx));
  schemas.push(
    `export const ${SCHEMA_NAMES.listResponse(agg.name)} = z.array(${agg.name}Response).openapi("${SCHEMA_NAMES.listResponse(agg.name)}");`,
  );
  const pagedSeen = new Set<string>();
  for (const { returnType } of ctx.queryHandlers ?? []) {
    const paged = returnType ? pagedReturn(returnType) : null;
    if (!paged || pagedSeen.has(paged.name)) continue;
    if (paged.arg.kind !== "entity" || paged.arg.name !== agg.name) continue;
    pagedSeen.add(paged.name);
    schemas.push(
      `export const ${paged.name} = z.object({ items: z.array(${zodForResponse(paged.arg, false)}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() }).openapi("${paged.name}");`,
    );
  }
  const fields = wireSpecs(ctx, agg, true);
  const label = labelField(fields, agg.displayDerived?.expr);
  const display = fields.some((f) => f.n === "display" && f.t.k === "text");
  schemas.push(
    "",
    `/** The store's description of a ${agg.name} row. */`,
    `export const ${agg.name}Model: ${MOCK.AggregateModel} = {`,
    `  name: ${A},`,
    `  schema: ${agg.name}Response,`,
    `  fields: ${JSON.stringify(fields)},`,
    ...(token ? [`  token: ${JSON.stringify(token)},`] : []),
    ...(display ? ["  display: true,"] : []),
    ...(display && label ? [`  label: ${JSON.stringify(label)},`] : []),
    "};",
  );

  const fn = `${lowerFirst(agg.name)}Routes`;
  const content = lines(
    "// Auto-generated: the mock target.  Do not edit by hand.",
    tsImportSlot("decimal.js"),
    tsImportSlot(NODE_MODULES.libSchemas),
    'import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";',
    tsImportSlot(NODE_MODULES.problemDetails, { order: ["ProblemDetails", "UuidString"] }),
    tsImportSlot(MOCK_RUNTIME, { order: ["AggregateModel", "MockStore"], inlineType: true }),
    "",
    tsDeclSlot(enumSchemaDecls(enumPool(ctx))),
    tsDeclSlot(
      valueObjectSchemaDecls(valueObjectPool(ctx), {
        rules: (vo) => singleFieldRules(vo.invariants, new Set(vo.fields.map((f) => f.name))),
      }),
    ),
    tsDeclSlot([PROVENANCE_LINEAGE_DECL]),
    "",
    ...schemas,
    "",
    `export function ${fn}(store: ${MOCK.MockStore}): OpenAPIHono {`,
    `  const app = ${MOCK.newApp}();`,
    "",
    "  return app;",
    "}",
    "",
  );
  return { path: `http/${lowerFirst(agg.name)}.routes.ts`, content, fn, segment: tag };
}
