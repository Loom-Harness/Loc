import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsImportSlot, tsNamed, tsPrivate } from "../../../generator/_imports/ts.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { renderHonoLogCall } from "../../../generator/_obs/render-hono.js";
import { nullishZod, tsInstantWire } from "../../../generator/typescript/codec-spelling.js";
import {
  renderCacheHit,
  renderCacheStore,
} from "../../../generator/typescript/emit/by-id-cache.js";
import { EVENT_STREAM_METHOD } from "../../../generator/typescript/event-stream-read.js";
import {
  aggregateModule,
  authModule,
  barrel,
  contextFiles,
  contextModules,
  dispatchModule,
  handlerImplModule,
  NODE_MODULES,
  repositoryModule,
  resourceModule,
  routesModule,
} from "../../../generator/typescript/layout.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import { redactWire, wireAnswer } from "../../../generator/typescript/repository-wire-builder.js";
import { DB, T, TT } from "../../../generator/typescript/ts-symbols.js";
import { tsNotFoundThrow } from "../../../generator/typescript/wire-policy-ts.js";
import { branchAnswer } from "../../../ir/plan/branch-answer.js";
import { type CachedHandlerRead, cachedHandlerRead } from "../../../ir/plan/cache.js";
import { crossOrgEmits } from "../../../ir/plan/cross-org-emit.js";
import { EFFECT_KEY_HEADER } from "../../../ir/plan/effect-key.js";
import { type EntryKind, requiresSignIn } from "../../../ir/plan/entry-surface.js";
import { type BodyEntry, type BodyGatePlan, bodyGatePlan } from "../../../ir/plan/gate-ladder.js";
import { type HatchHost, handlerHatch } from "../../../ir/plan/handler-hatch.js";
import {
  answersWireValue,
  bodyIsolation,
  bodyPorts,
  byIdLoadScope,
  handlerNeedsCurrentUser,
  handlerScope,
  type ResourceCalls,
  resourceCalls,
  savesOwedAtExit,
} from "../../../ir/plan/index.js";
import { aggregateWireMasked } from "../../../ir/plan/mask-points.js";
import { entryLimits, gatesTakenAhead, rateLimitsOf } from "../../../ir/plan/rate-limit.js";
import {
  pagedRunReadTakesCurrentUser,
  pagedRunUsesCurrentUser,
} from "../../../ir/plan/read-principal.js";
import { handlersDeleteRows } from "../../../ir/plan/referenced-delete.js";
import { handlerPatchedTypes, routedRequestSlot } from "../../../ir/plan/request-slot.js";
import {
  handlerConcurrency,
  type RouteConcurrency,
  routeConcurrency,
} from "../../../ir/plan/route-concurrency.js";
import { resolveRoute } from "../../../ir/plan/route-handler.js";
import { routeSuccess } from "../../../ir/plan/route-success.js";
import {
  serverDefaultedFields,
  serverDefaultsReadPrincipal,
} from "../../../ir/plan/server-default.js";
import type { PayloadIR } from "../../../ir/types/loom-ir.js";
import { bytesType } from "../../../ir/util/bytes-type.js";
import { commandedOperation, handlerAction } from "../../../ir/util/handler-action.js";
import { bodyCreatesNeedCurrentUser } from "../../../ir/util/op-gates.js";
import { wholeRecord } from "../../../ir/util/request-record.js";
import { responseMaskPlan, responseWireFor } from "../../../ir/util/response-wire.js";
import {
  reasonPhrase,
  successPhrase,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import { hatchStub } from "../../../util/hatch.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { blankTsLiterals, dropUnusedModuleDecls } from "../../../util/ts-scan.js";
import { commandMiddlewareLines } from "./command-entry.js";
import { errorLadderLines, raisesNotImplemented } from "./error-ladder.js";
import { handlerAnnouncer } from "./handler-history.js";
import {
  failureArms,
  hatchCtxName,
  hatchDeclaredErrors,
  hatchRequestName,
  hatchResultName,
  modelTypeModules,
  recordDecls,
  renderHatchContract,
  renderHatchWrapper,
  spellModelTypes,
} from "./hatch-wrapper.js";
import { projectionWireName } from "./projection-builder.js";
import { bodyZod, recordFieldSeeds, recordSchemaDecl } from "./record-body.js";
import { answersReferencedDelete } from "./referenced-delete.js";
import { voSchemaFields } from "./wire-schema-decls.js";

/** A route handler body's binding of the request principal. */
/** The route's masking principal read off the Hono context, which a dispatch
 *  entry takes as its `currentUser` parameter instead. */
const MASK_USER_FROM_HTTP = new RegExp(
  `\\(__c as unknown as \\{ get\\(k: "currentUser"\\): import\\("${authModule("user-types").replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"\\)\\.User \\| undefined \\}\\)\\.get\\("currentUser"\\) \\?\\? null`,
);
const CURRENT_USER_BIND = `    const currentUser = (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User }).get("currentUser");`;

// ---------------------------------------------------------------------------
// Explicit application/transport layer → Hono emission
// (unfoldable-api-derivation.md, Layers 3-4; A2 slice — the Hono sibling of the
// .NET A1 emitter in src/generator/dotnet/explicit-handlers-emit.ts).
//
// Reads the explicit `commandHandler` / `queryHandler` context members and the
// `route <METHOD> "<path>" -> <Ctx>.<Handler>` api bindings and emits one
// per-served-api router file:
//
//   commandHandler / queryHandler + route <M> <p> → an `app.openapi(createRoute
//     ({ method, path, ... }), async (__c) => { ... })` route whose body
//     runs the handler's workflow-statement body directly.
//
// PARALLEL emitter (like the .NET one): it reuses the Hono workflow body
// renderer (`honoWorkflowStmtTarget` + `renderExprWithParams` +
// `collectReposForWorkflow`, exported from workflow-builder.ts) but writes its
// own router shell, so the shipped workflow emitter stays byte-identical.  Hono
// has no mediator seam, so — unlike .NET, which emits `ICommand`/`IQuery`
// records + handler classes — each handler's logic is emitted DIRECTLY as an
// `app.openapi` route: bind the wire-coerced params to locals, construct repos
// inline, render the body statements, save at exit, then return the value.
//
// Param binding (M-T5.10 handler-param rewrite): a handler takes either a plain
// id/scalar param (path-bound when its name is a `{token}`, else a body field)
// OR a `command`/`query` request RECORD param (`requestRecordFor`).  A command
// record IS the JSON body (its fields deserialise into a materialised `cmd`
// object); a query record assembles from path + query-string (a `query` object);
// either way the body reads `cmd.<field>` / `query.<field>`.  A path-param id
// stays a SEPARATE handler param — a route `{orderId}` can't live in a body
// record — so its wire binding is unchanged from the flat-param form.
//
// Aggregate-return projection (C2, the Hono sibling of the .NET C1 in #1830): a
// handler that returns a domain aggregate/entity projects it to its wire shape
// via the owning repo's `toWire(...)` — reusing the repo the body already built
// for that aggregate (or constructing one when the return aggregate was never
// loaded).  A collection return maps each element; id / scalar returns serialise
// as-is (`<expr> as unknown`).  A scaffolded read now DECLARES a `<Agg>Response`
// return, which `normalizeHandlerReturn` maps back to the entity for projection.
//
// 200-body typing (M-T5.10): a handler that returns a SINGLE aggregate/entity
// types its 200 as that entity's `<Agg>Response`, imported from the aggregate's
// own routes file (the same schema `http/views.ts` imports; single-registered
// there so the spec keeps one `$ref`).  Its `repo.toWire(...)` body yields
// exactly that shape, so schema and value agree under strict tsc.  A plain
// scalar or a record of plain scalars types its 200 too (`scalarWire`).
// Collection / id / enum / VO returns keep `z.unknown()` — their
// `<expr> as unknown` body cast is deliberately loose and a typed schema would
// reject it.
// ---------------------------------------------------------------------------

import { groupOperand } from "../../../generator/_expr/grouping.js";
import { spellMarkers } from "../../../generator/_imports/symbol.js";
import { requestComponentNamer } from "../../../generator/_openapi/request-component-names.js";
import {
  discriminatedUnionZod,
  opUnionResponses,
  type UnionMember,
  type UnionMemberField,
  type UnionMoneyKey,
  unionMemberObjects,
  unionMembers,
  unionMoneyArms,
} from "../../../generator/_payload/union-wire.js";
import {
  camelId,
  DOMAIN_NAMES,
  opHandler,
  SCHEMA_NAMES,
} from "../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../generator/_workflow/stmt-target.js";
import { renderOperationReturnType } from "../../../generator/typescript/emit/aggregate.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { dispatchedRecord } from "../../../ir/plan/command-bus.js";
import { eventStreamUnionAggregate } from "../../../ir/plan/event-stream.js";
import { pageMethodName } from "../../../ir/plan/query-method.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
} from "../../../ir/stdlib/generics.js";
import type {
  ApiIR,
  CommandHandlerIR,
  DeployableIR,
  EnrichedBoundedContextIR,
  EnumIR,
  ExprIR,
  QueryHandlerIR,
  RouteIR,
  SystemIR,
  TypeIR,
  ValueObjectIR,
  WorkflowStmtIR,
} from "../../../ir/types/loom-ir.js";
import { isQueryTimeProjection } from "../../../ir/types/loom-ir.js";
import { peelCollection, peelNullable, wireTypeInfo } from "../../../ir/types/wire-types.js";
import { type EntryResult, entryErrorTags, entryResult } from "../../../ir/util/entry-result.js";
import {
  entityForResponse,
  normalizeHandlerReturn,
  requestRecordFor,
  routedAbsenceAnswers404,
} from "../../../ir/util/handler-contracts.js";
import {
  eventStreamReadStmt,
  pagedRunArgs,
  pagedRunFindName,
  pagedRunGates,
  pagedRunSortColumns,
  pagedRunSortDefault,
  requirePagedRunStmt,
} from "../../../ir/util/paged-run.js";
import {
  collectReachableTypes,
  enumPool,
  orderValueObjectsByDependency,
  valueObjectPool,
} from "../../../ir/util/reachable-types.js";
import {
  claimsDerivedCreate,
  type RoutedParamSource,
  type RouteReplyPlan,
  routedErrorStatuses,
  routedParamBindings,
  routedParamSource,
  routedWireName,
  routeFormBody,
  routeReplyPlan,
} from "../../../ir/util/routed-handler.js";
import { workflowEmits } from "../../../ir/util/walk.js";
import { writeScopeContext } from "../../../ir/util/write-scope-guards.js";
import { EVENT_STREAM_META_FIELDS } from "../../../util/event-stream.js";
import { repositoryName, snake } from "../../../util/naming.js";
import { FIND_ABSENT_DETAIL } from "../../../util/repository-contract.js";
import {
  emitWireSchema,
  PROVENANCE_LINEAGE_DECL,
  QUERY_BOOL,
  RESPONSE_UUID,
  requiredParam,
  SORT_DIR_ZOD,
  serverDefaultCoalesce,
  tsMoneyEntry,
  tsNeedsEncode,
  txWrapperCall,
  wireToDomainExpr,
  zodFor,
  zodForResponse,
  zodForResponseInner,
} from "./routes-builder.js";
import {
  bodySends,
  type CountedEntry,
  carriedLetLines,
  collectReposForWorkflow,
  countedEntryLines,
  dispatchWorkflowEvents,
  entryErrorAnswer,
  entryResultLines,
  honoWorkflowStmtTarget,
  maskedAggregates,
  mergeHandlerReadRepoRepos,
  NO_CROSS_ORG,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  sendsNeedUser,
  takeLine,
  transactionOpts,
} from "./workflow-builder.js";
import type { SentRecord } from "./workflow-send-builder.js";

// Response-boundary read masking (`mask unless`) for explicit handler routes —
// the `__c` twin of routes-builder's `maskUserBind`/`wireResp`.
function maskBind(masked: boolean, pad: string): string[] {
  return masked
    ? [
        `${pad}const __maskUser = (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser") ?? null;`,
      ]
    : [];
}
function wireRespH(masked: boolean, repoVar: string, varExpr: string): string {
  return masked
    ? `${repoVar}.toWireMasked(${varExpr}, __maskUser)`
    : `${repoVar}.toWire(${varExpr})`;
}

type Handler = CommandHandlerIR | QueryHandlerIR;

// --- Extern handler (bodyless) — scaffold-once user impl file --------------
// An `extern` commandHandler / queryHandler has NO DSL body: the route
// still wires up identically (metadata + param coercion), but instead of a
// rendered workflow body it calls a scaffold-once, user-owned impl module the
// user fills in.  The impl path/name is DETERMINISTIC and stable forever
// (renames would orphan user code): `<context>/<kebab>-handler-impl.ts`
// exporting `<camelName>Impl`.  The types that file imports are generated beside
// it (`<kebab>-handler-contract.ts`, rewritten on every build), so the user's
// file holds no copy of anything the model decides.

/** Kebab basename of a handler impl file (`PlaceOrder` → `place-order`).  A
 *  name that already ends in `Handler` keeps one: the file adds the suffix
 *  (`ChargeInvoiceHandler` → `charge-invoice`, so `charge-invoice-handler-impl.ts`). */
const handlerKebab = (name: string): string => {
  const stem = name.length > "Handler".length ? name.replace(/Handler$/, "") : name;
  return snake(stem).replace(/_/g, "-");
};
/** The system and deployable a route is served on. */
export interface CacheHost {
  readonly sys: SystemIR;
  readonly deployable: DeployableIR;
}

/** The request id a cached handler route reads its entry under: the bound
 *  param, or the record field the load reads. */
function cachedIdExpr(cached: CachedHandlerRead): string {
  const param = DOMAIN_NAMES.ts.binding(cached.id.param);
  return cached.id.field === undefined
    ? param
    : `${param}.${DOMAIN_NAMES.ts.field(cached.id.field)}`;
}

/** The exported impl function name (`PlaceOrder` → `placeOrderImpl`). */
const externImplFn = (name: string): string => `${DOMAIN_NAMES.ts.stem(name)}Impl`;
/** Emitted impl file path (`out.set` key): in the handler's context. */
const externImplFilePath = (context: string, name: string): string =>
  contextFiles(context).handlerImpl(handlerKebab(name));
/** The impl function as a reference whose import derives from its use. */
const externImplRef = (context: string, name: string): string =>
  ref(tsNamed(handlerImplModule(context, handlerKebab(name)), externImplFn(name)));
/** Path-param zod for a wire-coerced route segment.  An id is a guid — a
 *  uuid string, the same `UuidString` the workflow-instance `{id}` param uses;
 *  scalars split numeric/textual. */
export function pathParamZod(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  // An optional (query) param is the inner type's parse, absent allowed — the
  // binding's `== null ? null : …` then hands the handler `T | null`.
  if (t.kind === "optional") return `${paramParse(t.inner, ctx)}.optional()`;
  return requiredParam(paramParse(t, ctx), t);
}

function paramParse(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  if (t.kind === "id") return T.UuidString;
  if (t.kind === "primitive") {
    switch (t.name) {
      case "bool":
        // A path segment is a string, so `z.coerce.boolean()` bound
        // `/flag/false` to `true`.  Same four-spelling parse as a query bool.
        return QUERY_BOOL;
      default:
        // A path segment is text, exactly like a query value: parse it with the
        // query schema, so a `datetime` / `money` / `decimal` arrives as the
        // domain type the handler takes (`z.string()` handed the raw text on),
        // and an `int` / `long` carries the column bound its query schema does.
        return zodFor(t, "query");
    }
  }
  // An enum segment validates against its members.  Inlined: the `<E>Schema`
  // const a query enum names lives in the aggregate's own routes file.
  if (t.kind === "enum") {
    const e = enumPool(ctx).find((x) => x.name === t.name);
    if (e) return `z.enum([${e.values.map((v) => JSON.stringify(v)).join(", ")}])`;
  }
  return "z.string()";
}

/** `expr` ready to take an `as` cast: a compound expression (`p !== null`)
 *  is parenthesised, so the cast applies to all of it. */
function castable(expr: string): string {
  if (/^[\w.$]+$/.test(expr) || /^"[^"]*"$/.test(expr)) return expr;
  // Already one parenthesised whole: its opening paren closes at the end.
  if (expr.startsWith("(")) {
    let depth = 0;
    for (let i = 0; i < expr.length; i++) {
      if (expr[i] === "(") depth++;
      else if (expr[i] === ")" && --depth === 0) return i === expr.length - 1 ? expr : `(${expr})`;
    }
  }
  return `(${expr})`;
}

/** A plain identifier: a wire name spelled bare as an object key or member. */
const IDENT = /^[A-Za-z_$][\w$]*$/;

/** An object key for wire name `wire`: bare when it is an identifier. */
function wireKey(wire: string): string {
  return IDENT.test(wire) ? wire : JSON.stringify(wire);
}

/** The wire schema and TypeScript type of a handler result whose wire value is
 *  its in-memory value: a plain scalar, or a payload record of plain scalars
 *  (`CanResult { allowed }`).  Money and datetime encode on the wire, so they
 *  are not plain.  Undefined for any other result. */
function scalarWire(
  t: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): { schema: string; ts: string } | undefined {
  if (t?.kind === "primitive") {
    switch (t.name) {
      case "string":
      case "guid":
        return { schema: zodForResponse(t, false), ts: "string" };
      case "int":
      case "long":
        return { schema: zodForResponse(t, false), ts: "number" };
      case "bool":
        return { schema: zodForResponse(t, false), ts: "boolean" };
      default:
        return undefined;
    }
  }
  if (t?.kind !== "entity" || t.declKind !== "payload") return undefined;
  const rec = ctx.payloads.find((p) => p.name === t.name && !p.variants);
  if (!rec || rec.fields.length === 0) return undefined;
  const fields = rec.fields.map((f) => ({
    name: f.name,
    wire: f.optional ? undefined : scalarWire(f.type, ctx),
  }));
  if (fields.some((f) => !f.wire)) return undefined;
  return {
    schema: `z.object({ ${fields.map((f) => `${f.name}: ${f.wire!.schema}`).join(", ")} })`,
    ts: `{ ${fields.map((f) => `${f.name}: ${f.wire!.ts}`).join("; ")} }`,
  };
}

/** The response schema of a handler result made of declared records: the fields
 *  of a `payload` / `response` record, and lists and options of them.  The body
 *  answers the value as JSON spells it, which is what the schema names, so the
 *  answer is cast past its in-memory type (`never`).  Undefined for a result
 *  holding an aggregate, a projection row, a union or raw bytes: those answer
 *  through their own projections. */
function recordAnswer(
  t: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): { schema: string; ts: "never" } | undefined {
  const as = (schema: string | undefined) =>
    schema === undefined ? undefined : { schema, ts: "never" as const };
  if (!t) return undefined;
  switch (t.kind) {
    case "optional": {
      const inner = recordAnswer(t.inner, ctx);
      return as(inner && nullishZod(inner.schema));
    }
    case "array": {
      const inner = recordAnswer(t.element, ctx);
      return as(inner && `z.array(${inner.schema})`);
    }
    case "id":
    case "enum":
    case "valueobject":
      return as(zodForResponse(t, false));
    case "primitive":
      return t.name === "bytes" ? undefined : as(zodForResponse(t, false));
    case "entity": {
      if (t.declKind !== "payload" && t.declKind !== "response") return undefined;
      const rec = ctx.payloads.find((p) => p.name === t.name && !p.variants);
      if (!rec || rec.fields.length === 0 || entityForResponse(rec.name, ctx)) return undefined;
      const fields: string[] = [];
      for (const f of rec.fields) {
        const wire = recordAnswer(f.type, ctx);
        if (!wire) return undefined;
        const zod =
          f.optional && f.type.kind !== "optional" ? nullishZod(wire.schema) : wire.schema;
        fields.push(`${f.name}: ${zod}`);
      }
      return as(`z.object({ ${fields.join(", ")} })`);
    }
    case "union":
    case "genericInstance":
    case "none":
    case "slot":
    case "action":
      return undefined;
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** The workflow instance read a handler returns, if it returns one. */
function returnedInstanceRead(
  h: Handler,
): Extract<Handler["statements"][number], { kind: "instance-let" }> | undefined {
  return h.statements.find(
    (st): st is Extract<typeof st, { kind: "instance-let" }> =>
      st.kind === "instance-let" && h.returnValue?.kind === "ref" && h.returnValue.name === st.name,
  );
}

/** The schema and cast of a handler's own-spelled answer: a plain scalar or
 *  record of them as it is, any other record through `recordAnswer`.  A
 *  workflow instance read answers the instance schema instead. */
function declaredAnswer(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { schema: string; ts: string } | undefined {
  if (h.extern || !h.returnValue || !h.returnType) return undefined;
  const scalar = scalarWire(h.returnType, ctx);
  if (scalar) return scalar;
  if (returnedInstanceRead(h)) return undefined;
  let t: TypeIR = h.returnType;
  while (t.kind === "array" || t.kind === "optional") t = t.kind === "array" ? t.element : t.inner;
  return t.kind === "entity" ? recordAnswer(h.returnType, ctx) : undefined;
}

/** The types whose schemas `recordAnswer` names: its records' field types. */
function recordAnswerSeeds(t: TypeIR, ctx: EnrichedBoundedContextIR): TypeIR[] {
  if (t.kind === "array") return recordAnswerSeeds(t.element, ctx);
  if (t.kind === "optional") return recordAnswerSeeds(t.inner, ctx);
  if (t.kind !== "entity") return [t];
  const rec = ctx.payloads.find((p) => p.name === t.name);
  return (rec?.fields ?? []).flatMap((f) => recordAnswerSeeds(f.type, ctx));
}

/** The aggregate a handler's return resolves to (for the `repo.toWire(...)`
 *  projection) + whether it's a collection.  Normalises a declared `<Agg>Response`
 *  return back to the entity it projects (a scaffolded read declares the response
 *  record; the handler body still returns the domain entity), so both the
 *  hand-written `: Order` and scaffolded `: OrderResponse` forms project alike.
 *  Undefined for an id / scalar / void return, which serialises as-is. */
function returnEntity(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { agg: string; isCollection: boolean; respName: string } | undefined {
  const norm = normalizeHandlerReturn(h.returnType, ctx);
  // An expected-failure union projects arm by arm (`entryHandlerBody`).
  if (!norm || norm.kind === "union") return undefined;
  const info = wireTypeInfo(norm, "response");
  if (info.refKind !== "entity") return undefined;
  const owning =
    ctx.aggregates.find((a) => a.name === info.base) ??
    ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base));
  return owning
    ? { agg: owning.name, isCollection: info.isCollection, respName: `${info.base}Response` }
    : undefined;
}

/** The statements turning what an `extern` body returned (`v`) into the
 *  response body, or undefined when the result holds no aggregate.  The body
 *  hands back domain objects, whose state is private and unmasked, so each
 *  aggregate in the result goes out through its repository's `toWire` /
 *  `toWireMasked`, as a bodied handler's does.  A union's aggregate variant is
 *  the tagged record the body built: only the response record's fields go out,
 *  redacted by the same mask plan. */
function externProjection(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): ((v: string) => string[]) | undefined {
  const rt = h.returnType;
  if (!rt) return undefined;
  if (rt.kind === "union") {
    const arms = ctx.aggregates.filter((a) =>
      rt.variants.some((t) => t.kind === "entity" && t.name === a.name),
    );
    if (arms.length === 0) return undefined;
    return (v) =>
      arms.flatMap((agg) => {
        const plan = responseMaskPlan(ctx.payloads, agg, agg.parts);
        const keys = responseWireFor(ctx.payloads, agg).map((f) => `${f.name}: __arm.${f.name}`);
        const id = keys.some((k) => k.startsWith("id:")) ? [] : ["id: __arm.id"];
        return [
          `    if (${v}.type === ${JSON.stringify(agg.name)}) {`,
          `      const __arm = ${v} as Record<string, unknown>;`,
          `      const __wire: Record<string, unknown> = { ${[...id, ...keys].join(", ")} };`,
          ...(plan
            ? [
                `      const currentUser = ${T.requireCurrentUser}();`,
                ...redactWire(plan, "__wire", "      ", { n: 0 }),
              ]
            : []),
          `      ${v} = { type: ${JSON.stringify(agg.name)}, ...__wire };`,
          `    }`,
        ];
      });
  }
  const paged = pagedReturn(rt);
  const found = paged
    ? ctx.aggregates.find((a) => paged.arg.kind === "entity" && a.name === paged.arg.name)
    : ctx.aggregates.find((a) => a.name === returnEntity(h, ctx)?.agg);
  if (!found) return undefined;
  const repo = `__out${found.name}`;
  const method = aggregateWireMasked(found) ? "toWireMasked" : "toWire";
  const wire = (x: string): string =>
    `${repo}.${method}(${x} as Parameters<typeof ${repo}.${method}>[0]${
      method === "toWireMasked" ? `, ${T.requireCurrentUser}()` : ""
    })`;
  const collection = !paged && returnEntity(h, ctx)!.isCollection;
  return (v) => [
    `    const ${repo} = new ${found.name}Repository(db, events);`,
    ...(paged
      ? [
          `    const __page = ${v} as { items: unknown[] };`,
          `    ${v} = { ...__page, items: __page.items.map((__e) => ${wire("__e")}) };`,
        ]
      : collection
        ? [`    ${v} = (${v} as unknown[]).map((__e) => ${wire("__e")});`]
        : [`    ${v} = ${v} == null ? ${v} : ${wire(v)};`]),
  ];
}

/** The part or aggregate entities a response-side type names, each with the
 *  aggregate that owns it: the `<Entity>Response` schemas `zodForResponseInner`
 *  spells for it (through nullables, collections and provenance carriers). */
function responseEntityOwners(
  t: TypeIR,
  ctx: EnrichedBoundedContextIR,
): Array<{ agg: string; respName: string }> {
  const info = wireTypeInfo(t, "response");
  if (info.isNullable) return responseEntityOwners(peelNullable(t), ctx);
  if (info.isCollection) return responseEntityOwners(peelCollection(t), ctx);
  if (info.refKind === "provenanced") return responseEntityOwners(info.carried!, ctx);
  if (info.refKind !== "entity") return [];
  const owning =
    ctx.aggregates.find((a) => a.name === info.base) ??
    ctx.aggregates.find((a) => a.parts.some((p) => p.name === info.base));
  return owning ? [{ agg: owning.name, respName: `${info.base}Response` }] : [];
}

/** The `<Agg> paged` return of a paged handler whose carrier is an aggregate or
 *  part entity, whose items are the entity's `<Entity>Response`.  A
 *  payload-record carrier (an audit history) keeps the loose 200 body. */
function entityPagedReturn(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { arg: TypeIR; name: string } | undefined {
  const paged = h.returnType ? pagedReturn(h.returnType) : null;
  return paged && responseEntityOwners(paged.arg, ctx).length > 0 ? paged : undefined;
}

/** The page an event-stream read answers: `<Aggregate>EventPaged` over the
 *  stream's tagged union, whose every arm also carries the log row's members
 *  (`EVENT_STREAM_META_FIELDS`), as the reference document declares them. */
function eventStreamPagedReturn(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { name: string; itemName: string; members: UnionMember[] } | undefined {
  const paged = h.returnType ? pagedReturn(h.returnType) : null;
  if (paged?.arg.kind !== "entity" || !eventStreamReadStmt(h)) return undefined;
  const union = paged.arg.name;
  const variants = ctx.payloads.find((p) => p.name === union)?.variants;
  if (!variants || eventStreamUnionAggregate(ctx, union) === undefined) return undefined;
  const meta = EVENT_STREAM_META_FIELDS.map(
    (m): UnionMemberField => ({
      name: m.name,
      type: { kind: "primitive", name: m.type },
      optional: false,
      isId: false,
    }),
  );
  const members = unionMembers([...variants], ctx).map(
    (m): UnionMember => ({
      tag: m.tag,
      shape: "record",
      fields: [...(m.shape === "record" ? m.fields : []), ...meta],
    }),
  );
  return { name: paged.name, itemName: `${union}Response`, members };
}

/** The declaration of a `<Carrier>Paged` response schema over one item's. */
function pagedSchemaDecl(name: string, item: string): string {
  return `const ${name} = z.object({ items: z.array(${item}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() }).openapi("${name}");`;
}

/** Emit the `app.openapi(...)` block for a paged-run queryHandler (`queryHandler
 *  H(...): <Agg> paged { let r = Repo.run(<Criterion>(args)); return r }`).  A
 *  paged read is a GET: the handler's own params become QUERY params (path
 *  tokens stay path params) joined by the `page`/`pageSize`/`sort`/`dir`
 *  pagination controls; the body calls the synthesized paged FIND repo method
 *  (`findAllBy<Criterion>`) and returns the envelope with items wire-projected.
 *  The 200 body declares the named `<Carrier>Paged` schema the reference
 *  contract names (imported from the aggregate routes file that exports it, or
 *  declared in the api file when no derived find does); the body stays the plain
 *  JSON envelope, cast to that schema's inferred type. */
function emitPagedRunHandler(
  apiName: string,
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const method = route.method.toLowerCase();
  // An event-stream read (`let e = Xs.events(id)`) pages one row's stored
  // events in version order: the route takes `page` / `pageSize` only.
  const stream = eventStreamReadStmt(h);
  // Otherwise the returned value is a `let`-ref bound to a `Repo.run(<Criterion>)`
  // (synthCriterion) statement — the shape enrich synthesized the paged FIND
  // for.  Locate it to recover the repo/aggregate + the paged find method name
  // (`retrievalName` = `findAllBy<Criterion>`) + the criterion args.
  const run = stream ? undefined : requirePagedRunStmt(h, ctx.name);
  // Each param's wire slots, from the shared binding: path tokens stay path
  // params; every other slot (a flat param, or a field of a `query` record
  // param) rides the query string beside the pagination controls.
  const bindings = routedParamBindings(route, h, ctx);
  const slots = bindings.flatMap((b) => b.slots);
  const pathParams = slots.filter((s) => s.source === "path");
  const queryParams = slots.filter((s) => s.source !== "path");
  // The request-wire local is `__query` when a handler param is itself named
  // `query` (a `query` record param), so the two never share a declaration.
  const wireVar = h.params.some((p) => p.name === "query") ? "__query" : "query";
  const out: string[] = [];
  out.push(`app.openapi(`);
  out.push(`  createRoute({`);
  out.push(`    method: "${method}",`);
  out.push(`    path: "${route.path}",`);
  out.push(`    tags: ["${apiName}"],`);
  out.push(`    operationId: "${camelId(opHandler(h.name))}",`);
  out.push(...commandMiddlewareLines(ctx, handlerEntryKey(h, ctx), "    "));
  const reqParts: string[] = [];
  if (pathParams.length > 0) {
    reqParts.push(
      `params: z.object({ ${pathParams.map((p) => `${p.name}: ${pathParamZod(p.type, ctx)}`).join(", ")} })`,
    );
  }
  const queryFields = [
    ...queryParams.map((p) => {
      const parse = zodFor(p.type, "query");
      return `${p.name}: ${p.default && p.type.kind !== "optional" ? `${parse}.optional()` : requiredParam(parse, p.type)}`;
    }),
    // Declared upper bounds — see the sibling paged-find schema in
    // routes-builder.ts (schemathesis F4).
    `page: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE}).default(${PAGED_DEFAULT_PAGE})`,
    `pageSize: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE_SIZE}).default(${PAGED_DEFAULT_PAGE_SIZE})`,
    ...(run
      ? [
          `sort: ${sortZod(pagedRunSortColumns(h, ctx))}.default(${JSON.stringify(pagedRunSortDefault(h, ctx))})`,
          `dir: ${SORT_DIR_ZOD}`,
        ]
      : []),
  ];
  reqParts.push(`query: z.object({ ${queryFields.join(", ")} })`);
  out.push(`    request: { ${reqParts.join(", ")} },`);
  out.push(`    responses: {`);
  const pagedName = (entityPagedReturn(h, ctx) ?? eventStreamPagedReturn(h, ctx))?.name;
  const pagedCast = pagedName ? ` as unknown as z.infer<typeof ${pagedName}>` : "";
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: ${pagedName ?? "z.unknown()"} } } },`,
  );
  out.push(...routedProblemResponseLines(route, h, ctx));
  out.push(`    },`);
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  if (pathParams.length > 0) out.push(`    const params = __c.req.valid("param");`);
  out.push(`    const ${wireVar} = __c.req.valid("query");`);
  const paramExprs = new Map<string, string>();
  const wireRead = (s: { name: string; source: RoutedParamSource }): string =>
    s.source === "path" ? `params.${s.name}` : `${wireVar}.${s.name}`;
  for (const b of bindings) {
    const local = DOMAIN_NAMES.ts.binding(b.param.name);
    if (b.record) {
      const fields = b.slots
        .map((s) => {
          const value = wireToDomainExpr(wireRead(s), s.type, ctx);
          const filled =
            s.default && s.source !== "path"
              ? serverDefaultCoalesce(wireRead(s), value, s.default)
              : value;
          return `${DOMAIN_NAMES.ts.field(s.name)}: ${filled}`;
        })
        .join(", ");
      out.push(`    const ${local} = { ${fields} };`);
    } else {
      const s = b.slots[0]!;
      out.push(`    const ${local} = ${wireToDomainExpr(wireRead(s), s.type, ctx)};`);
    }
    paramExprs.set(b.param.name, local);
  }
  // The handler's `requires` gates (`pagedHandler(requires:)` splices one) —
  // a 403 before the read, rendered through the shared workflow stmt target.
  const gates = pagedRunGates(h);
  if (pagedRunUsesCurrentUser(h, ctx)) {
    out.push(
      `    const currentUser = (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User }).get("currentUser");`,
    );
  }
  out.push(
    ...renderWorkflowStmtChunks(
      gates,
      honoWorkflowStmtTarget(
        ctx,
        bodyGatePlan(gates, ctx, "request"),
        paramExprs,
        byIdLoadScope({ statements: gates, savesAtExit: [] }, ctx),
        "db",
        "this",
      ),
      "    ",
    ).flat(),
    ...(h.rateLimit ? [takeLine(h.rateLimit, ctx, paramExprs, "    ")] : []),
  );
  if (stream) {
    // The row resolves through the entity read first (absent or out of scope
    // → `null` → the getById 404), then one page of its stored events.
    const repoVar = DOMAIN_NAMES.ts.stem(stream.repoName);
    const id = renderExprWithParams(stream.id, paramExprs, "this");
    out.push(`    const ${repoVar} = new ${stream.aggName}Repository(db, events);`);
    out.push(
      `    const result = await ${repoVar}.${EVENT_STREAM_METHOD}(${id}, ${wireVar}.page, ${wireVar}.pageSize);`,
    );
    out.push(`    if (!result) ${tsNotFoundThrow(stream.aggName, id)}`);
    out.push(`    return __c.json(result${pagedCast}, 200);`);
    out.push(`  },`);
    out.push(`);`);
    return out;
  }
  if (!run) throw new Error(`internal: paged queryHandler '${h.name}' has no run`);
  const repoVar = DOMAIN_NAMES.ts.stem(run.repoName);
  out.push(`    const ${repoVar} = new ${run.aggName}Repository(db, events);`);
  // Criterion args (handler params passed to the criterion) + the pagination
  // controls → the paged FIND method call.
  const critArgs = pagedRunArgs(run).map((a) => renderExprWithParams(a, paramExprs, "this"));
  const callArgs = [
    ...critArgs,
    `${wireVar}.page`,
    `${wireVar}.pageSize`,
    `${wireVar}.sort`,
    `${wireVar}.dir`,
    ...(pagedRunReadTakesCurrentUser(h, ctx) ? ["currentUser"] : []),
  ].join(", ");
  out.push(
    `    const result = await ${repoVar}.${pageMethodName(ctx, run.aggName, pagedRunFindName(run))}(${callArgs});`,
  );
  const runMasked = !!ctx.aggregates.find((a) => a.name === run.aggName && aggregateWireMasked(a));
  out.push(...maskBind(runMasked, "    "));
  out.push(
    `    return __c.json({ ...result, items: result.items.map((__e) => ${wireRespH(runMasked, repoVar, "__e")}) }${pagedCast}, 200);`,
  );
  out.push(`  },`);
  out.push(`);`);
  return out;
}

/** The declared non-2xx `responses:` lines of a routed route — the shared
 *  `routedErrorStatuses` set (415 exactly where the `requireJsonContentType`
 *  guard is emitted, 422 wherever a request part is zod-validated through the
 *  `defaultHook`), each a ProblemDetails body.  The not-found rung is titled
 *  as its runtime arm titles it. */
export function routedProblemResponseLines(
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const notFound = wireStatus("not-found", ctx.structuralErrorStatuses);
  return routedErrorStatuses(route, h, ctx).map((s) => {
    const description =
      s === notFound ? wireTitle("not-found", ctx.structuralErrorStatuses) : reasonPhrase(s);
    return `      ${s}: { description: ${JSON.stringify(description)}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`;
  });
}

/** Emit one `app.openapi(createRoute({...}), async (__c) => {...})` block
 *  for a route → handler binding.  Returns lines at router-body indent base
 *  (`app.openapi(` at column 0; the file builder wraps them +2). */
/** One explicit route.  A route with a `reply { … }` block answers through
 *  `replyWith`, which lays the result record on the response by the route's
 *  reply plan (`routeReplyPlan`): every success answer the body below writes is
 *  routed there, and the success response it declares is the plan's. */
function emitRouteHandler(
  ...args: Parameters<typeof emitRouteHandlerBody>
): ReturnType<typeof emitRouteHandlerBody> {
  const [api, route, h, ctx] = args;
  const out = emitRouteHandlerBody(...args);
  const plan = routeReplyPlan(route, h, ctx);
  if (!plan) return out;
  const status = routeSuccess(api, route, h).status;
  // A redirect's Location is checked against the deployable's own origin and
  // its `origins:` before it is sent.
  const redirect = status >= 300 && status < 400 ? (args[6]?.deployable.origins ?? []) : undefined;
  const spec = replySpecLiteral(plan, redirect);
  let declared = false;
  return out.map((line) => {
    if (!declared && line.startsWith(`      ${status}: { description: `)) {
      declared = true;
      return `      ${status}: ${replyResponseZod(plan, status, ctx)},`;
    }
    const m = /^(\s*)return __c\.json\((.*), (\d+)\);$/.exec(line);
    if (!m || Number(m[3]) !== status) return line;
    // The reply is built at run time from the plan; its shape is the one the
    // declared response names.
    const value = m[2]!.replace(/ as unknown$/, "");
    return `${m[1]}return replyWith(__c, ${value} as unknown as Record<string, unknown>, ${status}, ${spec}) as never;`;
  });
}

/** The `replyWith` spec of a reply plan, as a literal. */
function replySpecLiteral(plan: RouteReplyPlan, redirect: readonly string[] | undefined): string {
  const parts: string[] = [];
  if (plan.rawBody)
    parts.push(
      `raw: { field: ${JSON.stringify(plan.rawBody.field)}, mediaType: ${JSON.stringify(plan.rawBody.mediaType)}, bytes: ${plan.rawBody.bytes} }`,
    );
  parts.push(
    `headers: [${plan.headers.map((hd) => `[${JSON.stringify(hd.field)}, ${JSON.stringify(hd.header.toLowerCase())}]`).join(", ")}]`,
  );
  if (plan.attachment) parts.push(`attachment: ${JSON.stringify(plan.attachment)}`);
  if (redirect) parts.push(`redirect: { origins: ${JSON.stringify(redirect)} }`);
  return `{ ${parts.join(", ")} }`;
}

/** The success response a reply plan declares: the raw body's media type, or
 *  the JSON of the fields it leaves, and its headers. */
function replyResponseZod(
  plan: RouteReplyPlan,
  status: number,
  ctx: EnrichedBoundedContextIR,
): string {
  const parts = [`description: ${JSON.stringify(successPhrase(status))}`];
  const headers = plan.headers.map(
    (hd) => `${JSON.stringify(hd.header)}: ${pathParamZod(hd.type, ctx)}`,
  );
  if (plan.attachment) headers.push(`"Content-Disposition": z.string()`);
  if (headers.length > 0) parts.push(`headers: z.object({ ${headers.join(", ")} })`);
  if (plan.rawBody)
    parts.push(
      `content: { ${JSON.stringify(plan.rawBody.mediaType)}: { schema: ${plan.rawBody.bytes ? `z.string().openapi({ format: "binary" })` : "z.string()"} } }`,
    );
  else if (plan.jsonFields.length > 0)
    parts.push(
      `content: { "application/json": { schema: z.object({ ${plan.jsonFields.map((f) => `${f.name}: ${zodForResponse(f.type, !!f.optional || f.type.kind === "optional")}`).join(", ")} }) } }`,
    );
  return `{ ${parts.join(", ")} }`;
}

function emitRouteHandlerBody(
  api: Pick<ApiIR, "name" | "routeStatuses">,
  route: RouteIR,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  usingMikro: boolean,
  /** Receives the `dispatch<Record>` entry this handler's body becomes. */
  dispatchSink: DispatchBlock[] = [],
  /** The hosting deployable: the hand-written handler's plan reads it to
   *  decide whether the caller is on `ctx`. */
  hatchHost: HatchHost | undefined = undefined,
  /** Receives each request component this route's body names, with the
   *  aggregate routes file that declares it. */
  requestImports: Map<string, string> = new Map(),
  /** The system and deployable the route is served on: the cache plan reads
   *  them to decide whether the route answers the cached by-id read.  Absent
   *  for a dispatch entry, which is never the request door. */
  cacheHost: CacheHost | undefined = undefined,
  /** `--trace`: log the request body's keys (`wire_in`) and the answer's
   *  (`wire_out`), as the aggregate routes do. */
  emitTrace = false,
  /** The route reaches a workflow start (`routedStart`): the body is the
   *  workflow's, run through its record's `dispatch<Record>`. */
  start?: { readonly dispatch: SentRecord; readonly whole: boolean },
  /** The records a handler's `send` of a query dispatches.  A query commits
   *  nothing, so it needs no database here: its dispatch takes its own. */
  records: ReadonlyMap<string, SentRecord> = NO_RECORDS,
): string[] {
  // Whether the route's caller is resolved: a deployable with no sign-in emits
  // no principal module, so a body there is handed no principal.
  const hostPrincipal =
    hatchHost === undefined || requiresSignIn(hatchHost.deployable, hatchHost.sys);
  // The emits of the body that raise their event across tenants.
  const tenancyHost = cacheHost?.sys ?? hatchHost?.sys;
  const routeCrossOrg = tenancyHost ? crossOrgEmits(tenancyHost, h.statements) : NO_CROSS_ORG;
  // paged-run queryHandler: `queryHandler H(...): <Agg> paged { let r =
  // Repo.run(<Criterion>(args)); return r }`.  Handled before the generic path
  // (whose `returnEntity` → `wireTypeInfo` can't render a `paged` generic
  // carrier).  Reuses the #1904 paged FIND repo-method (synthesized onto the
  // aggregate's repository by enrich): the route exposes page/pageSize/sort/dir
  // + the handler's own params, calls `repo.findAllBy<Criterion>(...)`, and
  // returns the `{items,page,pageSize,total,totalPages}` envelope with items
  // wire-projected via `repo.toWire`.
  if (!h.extern && h.returnType && pagedReturn(h.returnType)) {
    return emitPagedRunHandler(api.name, route, h, ctx);
  }
  const method = route.method.toLowerCase();
  // Classify each handler param: a path-bound id/scalar (name in a `{token}`),
  // a `command`/`query` request RECORD (`cmd`/`query` — the body/query-string
  // deserialises into the payload's DTO; the body reads `cmd.<field>`), or a
  // legacy scalar body param.  A record's fields bind from the SAME request
  // location an equivalent flat param would (path if the field name is a route
  // token, else the query string on a bodyless method, else the body), so the
  // wire is unchanged.  The location is `routedParamSource`'s — the rule the
  // e2e surface and every other backend read too.
  // Each slot carries its wire name (`routedWireName`): the name its binding
  // gives it, else the field's own.
  // `defaulted`: the record field declares a default the door fills, so the
  // wire may leave the value out.
  type Slot = {
    name: string;
    type: TypeIR;
    source: RoutedParamSource;
    wire: string;
    defaulted: boolean;
  };
  const mayBeAbsent = (slot: Slot): boolean => slot.defaulted && slot.type.kind !== "optional";
  const absentZod = (slot: Slot, zod: string): string =>
    mayBeAbsent(slot) ? `${zod}.optional()` : zod;
  /** The type a query slot is parsed and published as: a defaulted one is not
   *  a required parameter (`requiredParam`). */
  const slotType = (slot: Slot): TypeIR =>
    mayBeAbsent(slot) ? { kind: "optional", inner: slot.type } : slot.type;
  const bodySlots: Slot[] = [];
  const pathSlots: Slot[] = [];
  const querySlots: Slot[] = [];
  // A `send` route's binding block reads a field off a header, the raw body,
  // or a form field or multipart part.
  const headerSlots: Slot[] = [];
  const formSlots: Slot[] = [];
  let rawBodySlot: Slot | undefined;
  const formBody = routeFormBody(route);
  const addSlot = (name: string, type: TypeIR, defaulted = false): void => {
    const source = routedParamSource(name, route, false);
    const slot = { name, type, source, wire: routedWireName(name, route) ?? name, defaulted };
    if (source === "raw-body") rawBodySlot = slot;
    else if (source === "header") headerSlots.push(slot);
    else if (source === "form" || source === "part") formSlots.push(slot);
    else (source === "path" ? pathSlots : source === "query" ? querySlots : bodySlots).push(slot);
  };
  /** The header a header slot reads, lower-cased as hono's validator keys it. */
  const headerKey = (slot: Slot): string => slot.wire.toLowerCase();
  // Per-param materialisation: a record param builds an object literal from its
  // field slots; every other param binds one wire-coerced local.
  type Materialised =
    | { kind: "scalar"; name: string }
    | {
        kind: "record";
        name: string;
        fields: { field: string; type: TypeIR; patched?: boolean; default?: ExprIR }[];
        /** Filling a server-sourced default reads the principal. */
        readsPrincipal: boolean;
      };
  const materialised: Materialised[] = [];
  // The derived request this route carries (`routedRequestSlot`): the route
  // names the derived router's component instead of spelling an anonymous
  // schema, so the two answer alike, and a merge patch (RS-47) leaves an absent
  // field `undefined` for the handler to fill from the stored row.
  const request = routedRequestSlot(ctx, route, h);
  let namedBody: string | undefined;
  if (request) {
    const { slot } = request;
    namedBody = requestComponentNamer(ctx)(
      slot.kind === "create"
        ? { kind: "create", aggregate: slot.aggregate.name }
        : { kind: "operation", aggregate: slot.aggregate.name, operation: slot.operation!.name },
    );
    requestImports.set(namedBody, `${routesModule(slot.aggregate.name)}`);
  }
  const patchedTypes = handlerPatchedTypes(ctx, h);
  for (const p of h.params) {
    const rec = requestRecordFor(p.type, ctx);
    if (rec) {
      const typeOfField = (f: { name: string; type: TypeIR }): TypeIR =>
        patchedTypes.get(f.name) ?? f.type;
      // The derived request's own schema applies its constant defaults
      // (`.default(…)`), so there the door fills only the server-sourced ones.
      const serverSourced = new Set(serverDefaultedFields(rec.fields).map((f) => f.name));
      const atDoor = (name: string): boolean =>
        serverSourced.has(name) ||
        namedBody === undefined ||
        routedParamSource(name, route, false) !== "body";
      const doorDefaults = new Map(
        rec.fields.flatMap((f) => (f.default && atDoor(f.name) ? [[f.name, f.default]] : [])),
      );
      for (const f of rec.fields) addSlot(f.name, typeOfField(f), doorDefaults.has(f.name));
      materialised.push({
        kind: "record",
        name: p.name,
        fields: rec.fields.map((f) => ({
          field: f.name,
          type: typeOfField(f),
          // A field the handler applies as a merge patch may be absent: the
          // record type says so whichever route (or the bus) builds it.
          patched: patchedTypes.has(f.name),
          default: doorDefaults.get(f.name),
        })),
        readsPrincipal: serverDefaultsReadPrincipal(rec.fields),
      });
    } else {
      addSlot(p.name, p.type);
      materialised.push({ kind: "scalar", name: p.name });
    }
  }
  // An extern handler returns iff it declares a returnType (there's no lowered
  // returnValue — the body is bodyless); a DSL-bodied handler returns iff its
  // body ends in a `return` (`returnValue`).
  const hasReturn = h.extern ? !!h.returnType : !!h.returnValue;
  // The route's success status and body shape (a declared `httpStatus
  // <Record> -> 201`; a result of type `X id` is the object `{ id }`).
  const success = routeSuccess(api, route, h);
  // The aggregate a DSL-bodied handler's entity return wire-projects through
  // (`repo.toWire(...)`); undefined for extern or a non-entity return.
  const ret = h.extern ? undefined : returnEntity(h, ctx);
  // Type the 200 only for a SINGLE aggregate/entity return that wire-projects —
  // the `repo.toWire(...) as z.infer<typeof <Agg>Response>` body then agrees with
  // the schema under strict tsc (the scaffolded aggregate GET route's contract).
  const typedResponseName = hasReturn && ret && !ret.isCollection ? ret.respName : undefined;
  // The cached by-id read this route answers (`cachedHandlerRead`).
  const cached =
    // A cached answer would skip the count.
    cacheHost && !h.extern && entryLimits(h, ctx).length === 0
      ? cachedHandlerRead(cacheHost.sys, ctx, h, cacheHost.deployable)
      : undefined;
  const cachedResponseType = typedResponseName ? `z.infer<typeof ${typedResponseName}>` : "unknown";
  // A scalar or declared-record answer declares its own wire schema, so the served 200 reads as the reference contract's does.
  const scalar = declaredAnswer(h, ctx);
  // A collection answer keeps a loose body but declares the array, so the
  // served document reads as the reference contract's list does.
  const answersList =
    hasReturn && !h.extern && h.returnType
      ? (() => {
          const norm = normalizeHandlerReturn(h.returnType, ctx);
          return !!norm && norm.kind !== "union" && wireTypeInfo(norm, "response").isCollection;
        })()
      : false;
  // A workflow instance read answers its instance rows: the 200 names the
  // `<Wf>InstanceResponse` the derived instance routes declare.
  const instanceRead = returnedInstanceRead(h);
  const instanceResp = instanceRead
    ? ref(tsNamed(NODE_MODULES.workflows, SCHEMA_NAMES.instanceResponse(instanceRead.workflowName)))
    : undefined;
  const instanceSchema =
    instanceResp && (instanceRead!.read.op === "all" ? `z.array(${instanceResp})` : instanceResp);
  const looseBodySchema = instanceSchema ?? (answersList ? "z.array(z.unknown())" : "z.unknown()");
  // The answer's static type must fit the declared schema: an array schema
  // takes `unknown[]`, not `unknown`.
  const plainCast = answersList ? "unknown[]" : "unknown";
  const looseCast = instanceResp
    ? `unknown as z.infer<typeof ${instanceResp}>${instanceRead!.read.op === "all" ? "[]" : ""}`
    : plainCast;
  let out: string[] = [];
  out.push(`app.openapi(`);
  out.push(`  createRoute({`);
  out.push(`    method: "${method}",`);
  out.push(`    path: "${route.path}",`);
  out.push(`    tags: ["${api.name}"],`);
  // The bare lower-first handler name — the operationId .NET (action name),
  // python (`operation_id=`) and java (method name) publish for the same route,
  // which the 5-way OpenAPI parity gate compares exactly.
  out.push(`    operationId: "${camelId(opHandler(h.name))}",`);
  out.push(...commandMiddlewareLines(ctx, handlerEntryKey(h, ctx), "    "));
  const reqParts: string[] = [];
  if (pathSlots.length > 0) {
    reqParts.push(
      `params: z.object({ ${pathSlots.map((s) => `${wireKey(s.wire)}: ${pathParamZod(s.type, ctx)}`).join(", ")} })`,
    );
  }
  if (querySlots.length > 0) {
    reqParts.push(
      `query: z.object({ ${querySlots.map((s) => `${wireKey(s.wire)}: ${pathParamZod(slotType(s), ctx)}`).join(", ")} })`,
    );
  }
  if (headerSlots.length > 0) {
    reqParts.push(
      `headers: z.object({ ${headerSlots.map((s) => `${JSON.stringify(headerKey(s))}: ${absentZod(s, `z.string()${s.type.kind === "optional" ? ".optional()" : ""}`)}`).join(", ")} })`,
    );
  }
  if (formBody) {
    // A form field is text, parsed as a query value is; a `bytes` part is a
    // file, a `string` part its text.
    const media =
      formBody === "multipart" ? "multipart/form-data" : "application/x-www-form-urlencoded";
    const fieldZod = (s: Slot): string =>
      s.source === "part" && bytesType(s.type.kind === "optional" ? s.type.inner : s.type)
        ? `z.custom<File>((v) => v instanceof File).openapi({ type: "string", format: "binary" })${s.type.kind === "optional" ? ".optional()" : ""}`
        : pathParamZod(s.type, ctx);
    reqParts.push(
      `body: { content: { "${media}": { schema: z.object({ ${formSlots.map((s) => `${wireKey(s.wire)}: ${absentZod(s, fieldZod(s))}`).join(", ")} }) } }, required: true }`,
    );
  }
  if (rawBodySlot) {
    reqParts.push(
      `body: { content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } }, required: true }`,
    );
  }
  if (bodySlots.length > 0) {
    // A field the handler passes on to a `patch(…)` update may be left out.
    const slotZod = (s: Slot): string =>
      patchedTypes.has(s.name) && s.type.kind !== "optional"
        ? `${bodyZod(s.type, ctx)}.optional()`
        : absentZod(s, bodyZod(s.type, ctx));
    const inline = `z.object({ ${bodySlots.map((s) => `${s.name}: ${slotZod(s)}`).join(", ")} })`;
    reqParts.push(`body: { content: { "application/json": { schema: ${namedBody ?? inline} } } }`);
  }
  // A parameterless command that takes over the derived create slot answers
  // that route's media-type contract: an optional JSON body, and a foreign
  // Content-Type refused with the declared 415.  Any other parameterless command
  // reads no body and accepts any request.
  const bodylessCommand = !h.extern && bodySlots.length === 0 && claimsDerivedCreate(route, ctx);
  if (bodylessCommand) {
    reqParts.push(
      `body: { content: { "application/json": { schema: z.object({}) } }, required: false }`,
    );
  }
  if (reqParts.length > 0) {
    out.push(`    request: { ${reqParts.join(", ")} },`);
  }
  // An expected-failure result (`T or E`): the success status declares the success arms and
  // each error arm's status its problem body, as on an operation route.
  const er = entryResult(h);
  const split =
    er && h.returnType?.kind === "union" ? opUnionResponses(h.returnType.variants, ctx) : null;
  const responsesAt = out.length;
  out.push(`    responses: {`);
  if (split) {
    out.push(
      `      ${success.status}: { description: ${JSON.stringify(successPhrase(success.status))}, content: { "application/json": { schema: ${split.successName} } } },`,
    );
    for (const st of split.errorStatuses) {
      out.push(
        `      ${st.status}: { description: ${JSON.stringify(reasonPhrase(st.status))}, content: { "application/problem+json": { schema: z.union([${T.ProblemDetails}, ${st.arms.map((a) => a.problemName).join(", ")}]) } } },`,
      );
    }
  } else if (success.body === "id-object") {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "OK"}", content: { "application/json": { schema: Create${success.idOf}Response } } },`,
    );
  } else if (success.body === "value") {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "OK"}", content: { "application/json": { schema: ${typedResponseName ?? scalar?.schema ?? looseBodySchema} } } },`,
    );
  } else {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "No content"}" },`,
    );
  }
  out.push(...routedProblemResponseLines(route, h, ctx));
  out.push(`    },`);
  if (split) {
    // A status an error arm answers is declared once, with the arm's problem body.
    const armStatuses = new Set(split.errorStatuses.map((st) => `${st.status}:`));
    const seen = new Set<string>();
    const resp = out.splice(responsesAt);
    const declared = resp.slice(1, -1).filter((l) => {
      const key = l.trim().split(" ")[0]!;
      if (!armStatuses.has(key)) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // Ascending by status, as every other route declares them.
    declared.sort((a, b) => Number(a.trim().split(":")[0]) - Number(b.trim().split(":")[0]));
    out.push(resp[0]!, ...declared, resp[resp.length - 1]!);
  }
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  // A port effect is keyed under the request's Idempotency-Key, else this
  // execution (`PORT_EFFECT_KEY_BASES`).  A hand-written body's calls are not
  // known, so a body whose `ctx` carries ports is keyed whenever it runs.
  const keyed = h.extern
    ? (handlerHatch(h, ctx, hatchHost)?.ctx.ports.length ?? 0) > 0
    : bodyPorts(h.statements, [h.returnValue]).some((p) => p.kind === "effect");
  if (keyed)
    out.push(`    ${T.beginPortKeys}(__c.req.header(${JSON.stringify(EFFECT_KEY_HEADER)}));`);
  if (pathSlots.length > 0) out.push(`    const params = __c.req.valid("param");`);
  if (formBody) out.push(`    const __form = __c.req.valid("form");`);
  if (querySlots.length > 0) out.push(`    const __query = __c.req.valid("query");`);
  if (headerSlots.length > 0) out.push(`    const __headers = __c.req.valid("header");`);
  if (rawBodySlot)
    out.push(
      `    const __rawBody = await readRawBody(__c, ${bytesType(rawBodySlot.type)?.max ?? 0});`,
    );
  if (bodySlots.length > 0) {
    // A foreign Content-Type SKIPS hono's zod body validator (schemathesis F1).
    out.push(`    requireJsonContentType(__c);`);
    out.push(`    const __body = __c.req.valid("json");`);
    if (emitTrace) {
      // Keys only: a dev trace stream must not carry request values.
      out.push(
        `    ${renderHonoLogCall("wireIn", "keys: Object.keys(__body as Record<string, unknown>)", "__c")}`,
      );
    }
  } else if (bodylessCommand) {
    out.push(`    requireJsonContentType(__c);`);
  }
  // Bind each handler param to a local (path/body scalar → one wire-coerced
  // local; record → an object literal of wire-coerced fields), so every param
  // `ref` / `cmd.<field>` in the body renders against a local in scope.
  const paramExprs = new Map<string, string>();
  const slotOf = new Map(
    [
      ...pathSlots,
      ...querySlots,
      ...bodySlots,
      ...headerSlots,
      ...formSlots,
      ...(rawBodySlot ? [rawBodySlot] : []),
    ].map((sl) => [sl.name, sl]),
  );
  const wireSrc = (name: string): string => {
    const slot = slotOf.get(name)!;
    const at = IDENT.test(slot.wire) ? `.${slot.wire}` : `[${JSON.stringify(slot.wire)}]`;
    switch (slot.source) {
      case "raw-body":
        return "__rawBody";
      case "header":
        return `__headers[${JSON.stringify(headerKey(slot))}]`;
      case "path":
        return `params${at}`;
      case "query":
        return `__query${at}`;
      case "form":
      case "part":
        return `__form${at}`;
      default:
        return `__body.${name}`;
    }
  };
  // The raw body is already the field's bytes and a `bytes` part is read
  // from its file, up to the field's maximum; every other value is decoded
  // from its wire form.
  const toDomain = (name: string, type: TypeIR): string => {
    const slot = slotOf.get(name)!;
    if (slot.source === "raw-body") return wireSrc(name);
    const bytes = bytesType(type.kind === "optional" ? type.inner : type);
    if (slot.source === "part" && bytes)
      return type.kind === "optional"
        ? `(${wireSrc(name)} == null ? null : await readPart(${wireSrc(name)}, ${bytes.max}))`
        : `await readPart(${wireSrc(name)}, ${bytes.max})`;
    return wireToDomainExpr(wireSrc(name), type, ctx, true);
  };
  // A server-sourced default (`now()` / `currentUser.*`) is filled HERE, where
  // the record is built: the request door, as on the derived create route.  A
  // `currentUser.*` default reads the principal, so it is bound first.
  const principalAtDoor = materialised.some((m) => m.kind === "record" && m.readsPrincipal);
  if (principalAtDoor) out.push(CURRENT_USER_BIND);
  for (const m of materialised) {
    if (m.kind === "scalar") {
      const p = h.params.find((pp) => pp.name === m.name)!;
      out.push(`    const ${DOMAIN_NAMES.ts.binding(m.name)} = ${toDomain(m.name, p.type)};`);
    } else {
      // A merge-patch field the body leaves out stays `undefined`: the
      // handler reads that as "keep the stored value".
      const fields = m.fields
        .map((f) => {
          const value = toDomain(f.field, f.type);
          if (f.patched) {
            return `${DOMAIN_NAMES.ts.field(f.field)}: ${wireSrc(f.field)} === undefined ? undefined : ${value}`;
          }
          if (f.default && slotOf.get(f.field)!.source !== "path") {
            return `${DOMAIN_NAMES.ts.field(f.field)}: ${serverDefaultCoalesce(wireSrc(f.field), value, f.default)}`;
          }
          return `${DOMAIN_NAMES.ts.field(f.field)}: ${value}`;
        })
        .join(", ");
      out.push(`    const ${DOMAIN_NAMES.ts.binding(m.name)} = { ${fields} };`);
    }
    paramExprs.set(m.name, DOMAIN_NAMES.ts.binding(m.name));
  }
  // A body that reads `currentUser` (a `requires` gate — `getHandler` splices
  // the aggregate's read gate in — or an expression) needs it bound, exactly as
  // the workflow and aggregate routes bind it.
  if (
    !start &&
    hostPrincipal &&
    (handlerNeedsCurrentUser(h, ctx) ||
      (!h.extern && bodyCreatesNeedCurrentUser(h.statements, ctx)) ||
      sendsNeedUser(h.statements, records)) &&
    !principalAtDoor
  )
    out.push(CURRENT_USER_BIND);
  // A workflow start: the route builds the record and starts the workflow
  // through its `dispatch<Record>`, which answers the create's result (or an
  // error variant, rolled back) for the route to answer.
  if (start) {
    const record = start.whole
      ? DOMAIN_NAMES.ts.binding(h.params[0]!.name)
      : `{ ${h.params.map((p) => `${p.name}: ${DOMAIN_NAMES.ts.binding(p.name)}`).join(", ")} }`;
    if (start.dispatch.usesUser && !principalAtDoor) out.push(CURRENT_USER_BIND);
    const fn = ref(tsNamed(start.dispatch.module, start.dispatch.fn));
    const call = `${fn}(db, events, ${record}${start.dispatch.usesUser ? ", currentUser" : ""}${start.dispatch.counted ? ", true" : ""})`;
    if (er) {
      out.push(
        `    const handlerResult = (await ${call}) as { type: string } & Record<string, unknown>;`,
        ...entryErrorAnswer(er, ctx, "    ", "handlerResult"),
        ...entrySuccessAnswer(h, ctx, success.status),
      );
    } else if (hasReturn) {
      out.push(`    const __result = await ${call};`);
      out.push(
        success.body === "id-object"
          ? `    return __c.json({ id: __result as string }, ${success.status});`
          : `    return __c.json(__result as ${scalar?.ts ?? looseCast}, ${success.status});`,
      );
    } else {
      out.push(`    await ${call};`);
      out.push(`    return __c.body(null, ${success.status});`);
    }
    out.push(`  },`);
    out.push(`);`);
    return out;
  }
  // Extern handler: no DSL body — no workflow statements.  The generated
  // wrapper (`handlerHatch`: gates, unit of work, call, commit, events) runs
  // the scaffold-once user impl as `(request, ctx)`.  An aggregate in the
  // result goes out through its repository's wire projection
  // (`externProjection`); anything else serialises as the impl returned it.
  // The one catcher of a declared record is that record's `dispatch<Record>`
  // entry, and the route calls it.
  if (h.extern) {
    const hatch = handlerHatch(h, ctx, hatchHost)!;
    const only = materialised.length === 1 ? materialised[0] : undefined;
    const record = only?.kind === "record" ? h.params[0]!.type : undefined;
    const dispatched =
      hatch.record !== undefined && only?.kind === "record" && record?.kind === "entity";
    const declaredErrors = hatchDeclaredErrors(hatch);
    const contractType = (name: string): string =>
      refType(tsNamed(contextModules(ctx.name).handlerContract(handlerKebab(h.name)), name));
    const wrapper = renderHatchWrapper(hatch, ctx, {
      implFn: externImplRef(ctx.name, h.name),
      ctxType: contractType(hatchCtxName(h)),
      requestType: contractType(hatchRequestName(h)),
      paramExprs,
      hasReturn,
      usingMikro,
      success: { status: success.status, idObject: success.body === "id-object" },
      errorAnswer: dispatched ? "dispatch" : "route",
      successAnswer: (v) => entrySuccessAnswer(h, ctx, success.status, v),
      project: externProjection(h, ctx),
      ...(h.rateLimit ? { count: takeLine(h.rateLimit, ctx, paramExprs, "    ", dispatched) } : {}),
    });
    if (dispatched && only?.kind === "record" && record?.kind === "entity") {
      dispatchSink.push(dispatchFunction(ctx.name, record.name, only, wrapper, usingMikro));
      const usesUser = wrapper.some((l) => /\bcurrentUser\b/.test(l));
      const userArg = usesUser
        ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
        : "";
      const call = `${dispatchName(record.name)}(db, events, ${DOMAIN_NAMES.ts.binding(only.name)}${userArg}${entryArg(h, ctx)})`;
      if (declaredErrors.length > 0) {
        // The entry rolled a declared error back and returned it; the route
        // answers it, as it answers a success.
        out.push(
          `    const __result = (await ${call}) as { type: string } & Record<string, unknown>;`,
        );
        out.push(...entryErrorAnswer(failureArms(declaredErrors), ctx, "    ", "__result"));
        out.push(...entrySuccessAnswer(h, ctx, success.status, "__result"));
      } else if (hasReturn) {
        out.push(`    const __result = await ${call};`);
        out.push(
          success.body === "id-object"
            ? `    return __c.json({ id: __result as string }, ${success.status});`
            : `    return __c.json(__result as ${scalar?.ts ?? looseCast}, ${success.status});`,
        );
      } else {
        out.push(`    await ${call};`);
        out.push(`    return __c.body(null, ${success.status});`);
      }
    } else {
      if (hatch.ctx.principal && !principalAtDoor) out.push(CURRENT_USER_BIND);
      out.push(...wrapper);
    }
    out.push(`  },`);
    out.push(`);`);
    return out;
  }
  // Repos constructed inline on the request `db` (matches aggregate/workflow
  // routes).  `getById` throws AggregateNotFoundError → 404 via onError, so a
  // load needs no explicit guard.
  // A handler orchestrates `reading`-tier domain services exactly as a workflow
  // does, so it must construct the read-repo repositories those services take —
  // even when its own body never reads them directly.  It did not, and it also
  // rendered its `return` expression without the port resolver, so
  // `return Registration.isHolderFree(holder)` emitted an arity-short,
  // un-awaited call against `async isHolderFree(accounts, holder)` — TS2554 +
  // a Promise serialised as `{}`, with no diagnostic (M-T5.14).  The statement
  // path was already correct (`honoWorkflowStmtTarget` threads the resolver);
  // only these two seams were missing.
  // The route's optimistic-concurrency answer (`routeConcurrency`): the client's
  // `If-Match` is read into `__cc` and compared with the loaded row's version
  // right after its load; a read hands the loaded version back through `__cc`
  // for the `ETag` header.  A dispatched body takes `__cc` as a parameter.
  const cc = handlerConcurrency(ctx, h);
  const routeCc = routeConcurrency(route, ctx, h);
  const onlyParam = materialised.length === 1 ? materialised[0] : undefined;
  const dispatchesRecord =
    onlyParam?.kind === "record" &&
    h.params[0]!.type.kind === "entity" &&
    dispatchedRecord(ctx, h.name);
  if (routeCc || (cc && !dispatchesRecord)) {
    const ifMatch = routeCc?.readsIfMatch ? `{ ifMatch: __c.req.header("if-match") }` : "{}";
    out.push(`    const __cc: ${CONCURRENCY_CARRIER_TS} = ${ifMatch};`);
  }
  const bodyStart = out.length;
  const repos = mergeHandlerReadRepoRepos(
    collectReposForWorkflow(h),
    h.statements,
    hasReturn && h.returnValue ? [h.returnValue] : [],
    ctx,
  );
  const handleOf = repoHandles([h.statements], h.params);
  const repoVarByAgg = new Map(repos.map((r) => [r.aggName, handleOf(r.repoName)]));
  if (er) {
    const onlyParam = materialised.length === 1 ? materialised[0] : undefined;
    const recordParam = onlyParam?.kind === "record" ? h.params[0]!.type : undefined;
    if (
      onlyParam?.kind === "record" &&
      recordParam?.kind === "entity" &&
      dispatchedRecord(ctx, h.name)
    ) {
      // The dispatch runs the body and answers the tagged result; the route
      // answers each error arm and the success body.
      const body = entryHandlerBody(
        h,
        er,
        ctx,
        paramExprs,
        repos,
        usingMikro,
        "dispatch",
        success.status,
        cc,
        hostPrincipal,
        tenancyHost,
        !!routeCc?.sendsETag,
        records,
      );
      dispatchSink.push(
        dispatchFunction(ctx.name, recordParam.name, onlyParam, body, usingMikro, ENTRY_RESULT_TS),
      );
      const usesUser = body.some((l) => /\bcurrentUser\b|__maskUser/.test(l));
      const userArg = usesUser
        ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
        : "";
      out.push(
        `    const handlerResult = await ${dispatchName(recordParam.name)}(db, events, ${DOMAIN_NAMES.ts.binding(onlyParam.name)}${userArg}${entryArg(h, ctx)}${routeCc ? ", __cc" : ""});`,
        ...entryErrorAnswer(er, ctx, "    ", "handlerResult"),
        ...(routeCc?.sendsETag ? [ROW_ETAG_LINE] : []),
        ...entrySuccessAnswer(h, ctx, success.status),
      );
    } else {
      out.push(
        ...entryHandlerBody(
          h,
          er,
          ctx,
          paramExprs,
          repos,
          usingMikro,
          "route",
          success.status,
          cc,
          hostPrincipal,
          tenancyHost,
          !!routeCc?.sendsETag,
          records,
        ),
      );
    }
    out.push(`  },`);
    out.push(`);`);
    return out;
  }
  // A command handler runs in one transaction (`bodyIsolation`),
  // aggregate events buffered until it commits, so a failure part-way through
  // — a row outside the write scope, a later row's precondition — rolls back
  // the rows it already changed.  The body renders into `out` at the plain
  // indent and is re-indented into the transaction callback below.
  const writeScope = writeScopeContext(h.statements, ctx);
  const role = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command";
  // A command handler runs in one transaction, so its history rows commit with
  // the change they record.
  const isolation = bodyIsolation(handlerScope(h, role), ctx, tenancyHost);
  const inTx = isolation.holdsTransaction;
  const counted = countedEntry(
    h,
    ctx,
    paramExprs,
    routeCrossOrg,
    hostPrincipal,
    !!dispatchesRecord,
  );
  const head = out;
  head.push(...counted.lines);
  out = [];
  const [handle, dispatcher] = inTx ? ["tx", "__deferred"] : ["db", "events"];
  // An `emit` collects onto `workflowEvents`, dispatched once the body (and,
  // in a transaction, its commit) has succeeded — the workflow route's sink.
  const hasEmit = workflowEmits(h.statements).length > 0;
  if (hasEmit) head.push(`    const workflowEvents: Events.DomainEvent[] = [];`);
  const dispatchEmits = hasEmit ? [dispatchWorkflowEvents("    ", routeCrossOrg.size > 0)] : [];
  for (const r of repos) {
    out.push(
      `    const ${handleOf(r.repoName)} = new ${r.aggName}Repository(${handle}, ${dispatcher});`,
    );
  }
  // A handler that returns a domain aggregate projects it to its wire shape via
  // the owning repo's `toWire(...)` (the same projection the read routes
  // use), so the route serialises the contract — not the raw domain entity.
  // Reuse the repo the body already built for that aggregate; construct one when
  // the return aggregate was never loaded (e.g. a freshly created entity).
  let retRepoVar: string | undefined;
  if (ret) {
    retRepoVar = repoVarByAgg.get(ret.agg);
    if (!retRepoVar) {
      retRepoVar = handleOf(repositoryName(ret.agg));
      out.push(`    const ${retRepoVar} = new ${ret.agg}Repository(${handle}, ${dispatcher});`);
    }
  }
  // Load → mutate → save body, rendered through the shared Hono workflow stmt
  // target (handlers carry no `this` state, so the default `thisName` is inert).
  const readScope = readScopeOf(ctx, handleOf);
  const announcer = handlerAnnouncer(ctx, h.statements, h.savesAtExit, {
    handle,
    handleOf,
    usingMikro,
  });
  const answer = branchAnswer(h.statements, h.returnValue);
  const carried = carriedLetLines(answer, "    ");
  out.push(...carried.head);
  const chunks = renderWorkflowStmtChunks(
    h.statements,
    announcer.wrap(
      answersReferencedDelete(
        honoWorkflowStmtTarget(
          ctx,
          entryGatePlan(h, ctx, counted),
          paramExprs,
          byIdLoadScope(h, ctx),
          handle,
          "this",
          undefined,
          writeScope,
          undefined,
          bodySends(h.statements, { handle, events: dispatcher }, records),
          false,
          undefined,
          undefined,
          hostPrincipal,
          routeCrossOrg,
          handleOf,
          undefined,
          answer,
        ),
      ),
    ),
    "    ",
    h.savesAtExit,
  );
  out.push(...announcer.queues("    "));
  chunks.forEach((chunk, i) => {
    if (i < counted.gates) return;
    out.push(...chunk);
    if (cc && i === cc.loadIndex) {
      out.push(
        ...concurrencyLines(cc, {
          loaded: DOMAIN_NAMES.ts.binding(cc.loadedVar),
          id: renderExprWithParams(cc.idArg, paramExprs, "this", readScope),
          viaDispatch: !!dispatchesRecord,
          sendsETag: !!routeCc,
          pad: "    ",
        }),
      );
    }
  });
  out.push(...announcer.exitSaves(savesOwedAtExit(h.statements, h.savesAtExit), "    "));
  out.push(...carried.tail);
  if (hasReturn) {
    const retExpr = renderExprWithParams(h.returnValue!, paramExprs, "this", readScope);
    // A domain entity/part return projects to its wire shape via the owning
    // repo's `toWire(...)`; a collection maps each element.  A single-entity
    // return additionally casts to the typed 200's inferred schema (the
    // scaffolded aggregate route's `... as z.infer<typeof <Agg>Response>`
    // pattern) so the value satisfies the declared response under strict tsc.
    // Id / scalar returns serialise as-is.
    const retMasked =
      !!ret &&
      !!retRepoVar &&
      !!ctx.aggregates.find((a) => a.name === ret.agg && aggregateWireMasked(a));
    out.push(...maskBind(retMasked, "    "));
    // A `T?` entity return answers its miss as the find-absence 404, never a
    // `toWire(null)`: bind the value once, refuse null, project the binding.
    const absentIs404 = !!ret && routedAbsenceAnswers404(h, ctx);
    // The answer as the operand a serializer is applied to: `c ? a : b` is
    // grouped, or the step after it would take its last branch alone.
    const rows = groupOperand(retExpr, h.returnValue!, { parent: "postfix" });
    // Every row through `wire`; an absent list stays absent.
    const mapped = (wire: string): string =>
      h.returnType?.kind === "optional"
        ? `((rows) => (rows == null ? null : rows.map(${wire})))(${retExpr})`
        : `${rows}.map(${wire})`;
    let projected = retExpr;
    if (absentIs404) {
      out.push(`    const __found = ${retExpr};`);
      out.push(
        `    if (__found == null) throw new ${T.AggregateNotFoundError}(${JSON.stringify(FIND_ABSENT_DETAIL)});`,
      );
      projected = "__found";
    }
    // A projection return goes out through the projection's own wire step,
    // the one its read routes use.
    const projRet = projectionReturn(h);
    // A query-time projection's reader answers the wire value, so its rows go
    // out as they are; a folded projection's rows go through its wire step.
    const queryTimeRet =
      projRet !== undefined &&
      (ctx.projections ?? []).some((x) => x.name === projRet.name && isQueryTimeProjection(x));
    const projWire =
      projRet && !queryTimeRet
        ? ref(tsNamed(NODE_MODULES.projections, projectionWireName({ name: projRet.name })))
        : undefined;
    // The body can move into the dispatch module, which declares no response
    // schemas, so there it answers the plain cast and the route types the answer.
    const bodyCast = dispatchesRecord ? plainCast : looseCast;
    const payload = queryTimeRet
      ? `${retExpr} as ${bodyCast}`
      : projRet
        ? projRet.many
          ? `${mapped(projWire!)} as ${bodyCast}`
          : `${projRet.optional ? `((row) => (row == null ? null : ${projWire}(row)))` : projWire}(${retExpr}) as unknown`
        : ret
          ? ret.isCollection
            ? mapped(`(__e) => ${wireRespH(retMasked, retRepoVar!, "__e")}`)
            : typedResponseName
              ? `${wireRespH(retMasked, retRepoVar!, projected)} as z.infer<typeof ${typedResponseName}>`
              : `${wireRespH(retMasked, retRepoVar!, projected)}`
          : `${castable((answersWireValue(h) ? undefined : wireAnswer(retExpr, h.returnType, ctx)) ?? encodedScalar(h.returnType, retExpr))} as ${scalar?.ts ?? bodyCast}`;
    if (!inTx) out.push(...dispatchEmits);
    const inlineCache = cached && !dispatchesRecord ? cachedIdExpr(cached) : undefined;
    if (cached && inlineCache && success.body !== "id-object") {
      // The route runs the body itself: a hit answers before the load, a
      // miss stores the answer the body built.
      out.unshift(...renderCacheHit(cached.read, inlineCache, cachedResponseType, "    ", "__c"));
      const etag =
        routeCc?.sendsETag && cc
          ? `versionETag(${DOMAIN_NAMES.ts.binding(cc.loadedVar)}.${cc.versionField})`
          : "null";
      out.push(`    const __out = ${payload};`);
      out.push(...renderCacheStore(cached.read, inlineCache, "__out", etag, "    ", "__c"));
      out.push(`    return __c.json(__out, ${success.status});`);
    } else {
      out.push(
        // A body that becomes a dispatch entry answers from the route that
        // calls it, which logs there.
        ...((dispatchesRecord ? undefined : unionPlainAnswer(h, ctx, retExpr, success.status)) ??
          traceAnswer(
            emitTrace && !dispatchesRecord && answersObject(h, success.body),
            success.body === "id-object" ? `{ id: ${retExpr} as string }` : payload,
            success.status,
          )),
      );
    }
  } else {
    if (!inTx) out.push(...dispatchEmits);
    out.push(`    return __c.body(null, ${success.status});`);
  }
  if (inTx) {
    head.push(`    const __deferred = deferredDispatcher(events);`);
    head.push(`    const __response = await ${txWrapperCall(usingMikro)}`);
    for (const l of out) head.push(l === "" ? l : `  ${l}`);
    head.push(`    }${transactionOpts(isolation.level, usingMikro)});`);
    head.push(`    await __deferred.flush();`);
    head.push(...dispatchEmits);
    head.push(`    return __response;`);
  } else {
    head.push(...out);
  }
  const only = materialised.length === 1 ? materialised[0] : undefined;
  const record = only?.kind === "record" ? h.params[0]!.type : undefined;
  // The handler is the one catcher of its record (`dispatchedRecord`), so its
  // body becomes the record's dispatch entry.
  if (only?.kind === "record" && record?.kind === "entity" && dispatchedRecord(ctx, h.name)) {
    const body = head.splice(bodyStart);
    dispatchSink.push(dispatchFunction(ctx.name, record.name, only, body, usingMikro));
    const usesUser = body.some((l) => /\bcurrentUser\b|__maskUser/.test(l));
    const userArg = usesUser
      ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
      : "";
    const ccArg = routeCc ? ", __cc" : "";
    const call = `${dispatchName(record.name)}(db, events, ${DOMAIN_NAMES.ts.binding(only.name)}${userArg}${entryArg(h, ctx)}${ccArg})`;
    if (hasReturn) {
      const cachedId = cached ? cachedIdExpr(cached) : undefined;
      if (cached && cachedId) {
        head.push(...renderCacheHit(cached.read, cachedId, cachedResponseType, "    ", "__c"));
      }
      head.push(`    const __result = await ${call};`);
      if (routeCc?.sendsETag)
        head.push(`    __c.header("etag", versionETag(__cc.${ROW_VERSION_FIELD}!));`);
      if (cached && cachedId) {
        head.push(
          ...renderCacheStore(
            cached.read,
            cachedId,
            "__result",
            routeCc?.sendsETag ? `versionETag(__cc.${ROW_VERSION_FIELD}!)` : "null",
            "    ",
            "__c",
          ),
        );
      }
      head.push(
        ...(unionPlainAnswer(h, ctx, "__result", success.status) ??
          traceAnswer(
            emitTrace && answersObject(h, success.body),
            success.body === "id-object"
              ? "{ id: __result as string }"
              : `__result as ${typedResponseName ? `z.infer<typeof ${typedResponseName}>` : (scalar?.ts ?? looseCast)}`,
            success.status,
          )),
      );
    } else {
      head.push(`    await ${call};`);
      head.push(`    return __c.body(null, ${success.status});`);
    }
  }
  head.push(`  },`);
  head.push(`);`);
  return head;
}

/** `dispatch<Record>` — the one generated entry a request record is
 *  dispatched through: the handler's body (its repositories, transaction,
 *  saves, events and result) with the HTTP edge left to the caller.  The
 *  route binds the record and answers the result; a later caller (the
 *  command bus, a workflow `send`) calls the same function. */
/** The tagged value an expected-failure handler's dispatch answers. */
/** A route's `ETag` from the version its body carried out in `__cc`. */
const ROW_ETAG_LINE = `    __c.header("etag", versionETag(__cc.${ROW_VERSION_FIELD}!));`;

/** What a concurrency-aware route shares with its dispatch: the request's
 *  `If-Match` going in, the loaded row's version coming back for the `ETag`. */
const CONCURRENCY_CARRIER_TS = `{ ifMatch?: string; ${ROW_VERSION_FIELD}?: number }`;

/** The lines right after the handler's versioned load: a write compares the
 *  client's `If-Match` (the loaded version when absent) with the loaded
 *  version; a read publishes the loaded version, as the `ETag` header when
 *  the body runs in the route and through the carrier when it runs in the
 *  dispatch. */
function concurrencyLines(
  cc: RouteConcurrency,
  at: { loaded: string; id: string; viaDispatch: boolean; sendsETag: boolean; pad: string },
): string[] {
  const version = `${at.loaded}.${cc.versionField}`;
  if (cc.readsIfMatch) {
    return [
      `${at.pad}const __expected = ${ref(tsNamed(NODE_MODULES.problemDetails, "parseIfMatch"))}(__cc.ifMatch, ${version});`,
      `${at.pad}if (__expected !== ${version}) throw new ${T.ConcurrencyError}(${JSON.stringify(cc.aggregate.name)}, ${at.id});`,
    ];
  }
  if (at.viaDispatch) return [`${at.pad}__cc.${ROW_VERSION_FIELD} = ${version};`];
  return at.sendsETag ? [`${at.pad}__c.header("etag", versionETag(${version}));`] : [];
}

const ENTRY_RESULT_TS = "{ type: string } & Record<string, unknown>";

/** Where the body's call gates run: next to its loads, except those a counted
 *  entry already ran ahead of its transaction. */
function entryGatePlan(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  counted: CountedEntry,
): BodyGatePlan {
  const plan = bodyGatePlan(h.statements, ctx, "request", handlerEntry(h, ctx));
  return counted.counts ? gatesTakenAhead(plan) : plan;
}

/** A counted handler's gates and count, ahead of its body (`countedEntryLines`). */
function countedEntry(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  paramExprs: Map<string, string>,
  crossOrg: ReadonlySet<WorkflowStmtIR>,
  principal: boolean,
  inDispatch: boolean,
): CountedEntry {
  const entry = handlerEntry(h, ctx);
  return countedEntryLines({ ...h, limits: entryLimits(h, ctx) }, ctx, {
    paramExprs,
    door: "request",
    entry,
    crossOrg,
    principal,
    inDispatch,
  });
}

/** The argument by which a route tells a counted dispatch it is the entry. */
function entryArg(h: Handler, ctx: EnrichedBoundedContextIR): string {
  return entryLimits(h, ctx).length > 0 ? ", true" : "";
}

/** What a routed handler's body answers: a read or a write (`BodyEntry`). */
function handlerEntry(h: Handler, ctx: EnrichedBoundedContextIR): BodyEntry {
  return (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command";
}

function dispatchName(record: string): string {
  return `dispatch${record}`;
}

const NO_RECORDS: ReadonlyMap<string, SentRecord> = new Map();

/** One `dispatch<Record>` entry: its function text, the named record type it
 *  takes, and whether it takes the caller's user. */
export interface DispatchBlock {
  context: string;
  record: string;
  fn: string;
  usesUser: boolean;
  /** `export type <Record> = { … };` */
  recordDecl: string;
  /** `export async function dispatch<Record>(…) { … }` */
  lines: string[];
  /** The same function on the context's own database, for a deployable that
   *  keeps state in several (`ownHandle`): its handle parameter is taken
   *  through `onDatabase` before the body runs. */
  onDatabase(database: string): string[];
}

function dispatchFunction(
  context: string,
  record: string,
  param: { name: string; fields: { field: string; type: TypeIR; patched?: boolean }[] },
  routeBody: readonly string[],
  usingMikro: boolean,
  /** The dispatch's result type; `unknown` unless the body answers a typed value. */
  resultType = "unknown",
): DispatchBlock {
  const body = routeBody.map((l) => {
    const unindented = l.startsWith("  ") ? l.slice(2) : l;
    return (
      unindented
        .replace(/return __c\.json\(\{ id: (.*) as string \}, \d+\);$/, "return $1;")
        .replace(/return __c\.json\((.*), \d+\);$/, "return $1;")
        .replace(/return __c\.body\(null, \d+\);$/, "return undefined;")
        // The typed 200 is the route's schema; the dispatch answers the value.
        .replace(/ as z\.infer<typeof \w+>/g, " as unknown")
        .replace(MASK_USER_FROM_HTTP, "currentUser ?? null")
    );
  });
  const text = body.join("\n");
  const usesUser = /\bcurrentUser\b/.test(text);
  const recordDecl = `export type ${record} = { ${param.fields.map((f) => `${DOMAIN_NAMES.ts.field(f.field)}${f.patched ? "?" : ""}: ${renderTsType(f.type)}${f.patched ? " | undefined" : ""}`).join("; ")} };`;
  const params = [
    `${/\bdb\b/.test(text) ? "db" : "_db"}: ${usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`}`,
    `${/\bevents\b/.test(text) ? "events" : "_events"}: ${TT.DomainEventDispatcher}`,
    `${DOMAIN_NAMES.ts.binding(param.name)}: ${record}`,
    ...(usesUser ? [`__currentUser?: import("${authModule("user-types")}").User`] : []),
    ...(/\bif \(__entry\)/.test(text) ? ["__entry = false"] : []),
    ...(/\b__cc\b/.test(text) ? [`__cc: ${CONCURRENCY_CARRIER_TS} = {}`] : []),
  ];
  // The caller passes the request's user, absent on an anonymous call.  The
  // body reads it as the route that owned it did: bound as the user type (a
  // gate over `currentUser.<claim>` type-checks), with a mask's
  // `currentUser ?? null` still seeing an absent one.
  if (usesUser) {
    body.unshift(
      `  const currentUser = __currentUser as import("${authModule("user-types")}").User;`,
    );
  }
  return {
    context,
    record,
    fn: dispatchName(record),
    usesUser,
    recordDecl,
    lines: [
      `export async function ${dispatchName(record)}(${params.join(", ")}): Promise<${resultType}> {`,
      ...body,
      `}`,
    ],
    onDatabase: (database) =>
      params[0]!.startsWith("db:")
        ? [
            `export async function ${dispatchName(record)}(${[params[0]!.replace(/^db:/, "__given:"), ...params.slice(1)].join(", ")}): Promise<${resultType}> {`,
            `  const db = ${ownHandle(database, "__given")};`,
            ...body,
            `}`,
          ]
        : [
            `export async function ${dispatchName(record)}(${params.join(", ")}): Promise<${resultType}> {`,
            ...body,
            `}`,
          ],
  };
}

/** The body of a handler whose result declares an expected failure (`T or
 *  E`): it runs in ONE transaction, with aggregate events buffered until it
 *  commits.  An `error` answer rolls the whole command back — its saves and
 *  the error arm's own writes — announces nothing, and answers the error at
 *  its mapped status as problem+json; a success commits, flushes the events
 *  and answers the tagged success arm at the route's success status. */
function entryHandlerBody(
  h: Handler,
  er: EntryResult,
  ctx: EnrichedBoundedContextIR,
  paramExprs: Map<string, string>,
  repos: readonly { aggName: string; repoName: string }[],
  usingMikro: boolean,
  /** `dispatch` answers the tagged result and leaves the HTTP answer to the
   *  caller; `route` (the default) answers it here. */
  mode: "route" | "dispatch",
  /** The route's success status (`routeSuccess`). */
  successStatus: number,
  /** The `If-Match` comparison to run right after the versioned load. */
  cc?: RouteConcurrency,
  /** False in a deployable that resolves no caller (`requiresSignIn`). */
  principal = true,
  /** The system's tenancy, which decides the body's cross-tenant emits. */
  sys?: Pick<SystemIR, "tenancy" | "dataSources">,
  /** The route answers the loaded row's version as its `ETag`.  It is carried
   *  out of the transaction and set on the success answer alone. */
  sendsETag = false,
  records: ReadonlyMap<string, SentRecord> = NO_RECORDS,
): string[] {
  const crossOrg = sys ? crossOrgEmits(sys, h.statements) : NO_CROSS_ORG;
  const out: string[] = [];
  const all = [...repos];
  for (const arm of er.arms) {
    if (arm.kind === "aggregate" && !all.some((r) => r.aggName === arm.name)) {
      all.push({ aggName: arm.name, repoName: repositoryName(arm.name) });
    }
  }
  const handleOf = repoHandles([h.statements], h.params);
  const repoVarByAgg = new Map(all.map((r) => [r.aggName, handleOf(r.repoName)]));
  const hasEmit = workflowEmits(h.statements).length > 0;
  const counted = countedEntry(h, ctx, paramExprs, crossOrg, principal, mode === "dispatch");
  out.push(...counted.lines);
  out.push(`    let handlerResult!: { type: string } & Record<string, unknown>;`);
  out.push(`    const __rollback = new Error("expected failure");`);
  out.push(`    const __deferred = deferredDispatcher(events);`);
  if (hasEmit) out.push(`    const workflowEvents: Events.DomainEvent[] = [];`);
  out.push(`    try {`);
  out.push(`      await db.${usingMikro ? "transactional" : "transaction"}(async (tx) => {`);
  for (const r of all) {
    out.push(`        const ${handleOf(r.repoName)} = new ${r.aggName}Repository(tx, __deferred);`);
  }
  const readScope = readScopeOf(ctx, handleOf);
  const scope = handlerScope(
    h,
    (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command",
  );
  const announcer = handlerAnnouncer(ctx, h.statements, h.savesAtExit, {
    handle: "tx",
    handleOf,
    usingMikro,
  });
  const answer = branchAnswer(h.statements, h.returnValue);
  const carried = carriedLetLines(answer, "        ");
  out.push(...carried.head);
  const body = renderWorkflowStmtChunks(
    h.statements,
    announcer.wrap(
      answersReferencedDelete(
        honoWorkflowStmtTarget(
          ctx,
          entryGatePlan(h, ctx, counted),
          paramExprs,
          byIdLoadScope(h, ctx),
          "tx",
          "this",
          undefined,
          undefined,
          undefined,
          bodySends(h.statements, { handle: "tx", events: "__deferred" }, records),
          false,
          undefined,
          undefined,
          principal,
          crossOrg,
          handleOf,
          "handlerResult",
          answer,
        ),
      ),
    ),
    "        ",
    h.savesAtExit,
  ).flatMap((chunk, i) =>
    i < counted.gates
      ? []
      : cc && i === cc.loadIndex
        ? [
            ...chunk,
            ...concurrencyLines(cc, {
              loaded: DOMAIN_NAMES.ts.binding(cc.loadedVar),
              id: renderExprWithParams(cc.idArg, paramExprs, "this", readScope),
              viaDispatch: mode === "dispatch" || sendsETag,
              sendsETag: false,
              pad: "        ",
            }),
          ]
        : chunk,
  );
  out.push(...announcer.queues("        "), ...body);
  out.push(...announcer.exitSaves(savesOwedAtExit(h.statements, h.savesAtExit), "        "));
  out.push(...carried.tail);
  const errorTest = entryErrorTags(er)
    .map((t) => `handlerResult.type === ${JSON.stringify(t)}`)
    .join(" || ");
  out.push(
    ...entryResultLines(
      er,
      (e) => renderExprWithParams(e, paramExprs, "this", readScope),
      repoVarByAgg,
      "{}",
      "        ",
      maskedAggregates(ctx),
      "handlerResult",
    ),
  );
  out.push(`        if (${errorTest}) throw __rollback;`);
  out.push(`      }${transactionOpts(bodyIsolation(scope, ctx, sys).level, usingMikro)});`);
  out.push(`    } catch (err) {`);
  out.push(`      if (err !== __rollback) throw err;`);
  out.push(`    }`);
  if (mode === "dispatch") {
    // An error answer rolled the command back: nothing is announced.
    out.push(`    if (!(${errorTest})) {`);
    out.push(`      await __deferred.flush();`);
    if (hasEmit) out.push(dispatchWorkflowEvents("      ", crossOrg.size > 0));
    out.push(`    }`);
    out.push(`    return handlerResult;`);
    return out;
  }
  out.push(...entryErrorAnswer(er, ctx, "    ", "handlerResult"));
  out.push(`    await __deferred.flush();`);
  if (hasEmit) out.push(dispatchWorkflowEvents("    ", crossOrg.size > 0));
  if (sendsETag) out.push(ROW_ETAG_LINE);
  out.push(...entrySuccessAnswer(h, ctx, successStatus));
  return out;
}

/** The entry a handler's route is in the entry plan: the aggregate action its
 *  body is one of (a read runs in no command), else an explicit route. */
function handlerEntryKey(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { kind: EntryKind; owner: { handler: string; operation?: string; commandOperation?: string } } {
  const action = handlerAction(h, ctx);
  if (!action) {
    const commandOperation = commandedOperation(h, ctx);
    return {
      kind: "explicitRoute",
      owner: { handler: h.name, ...(commandOperation ? { commandOperation } : {}) },
    };
  }
  return {
    kind: action.kind,
    owner: {
      handler: h.name,
      ...("operation" in action ? { operation: action.operation.name } : {}),
    },
  };
}

/** The domain type of one encoded position of a union arm: a money leaf is a
 *  `Decimal`, an instant a `Date`, a value object its encoded fields' types. */
function armKeyType(k: UnionMoneyKey): string {
  const base =
    k.kind === "money"
      ? TT.Decimal
      : k.kind === "instant"
        ? "Date"
        : `{ ${k.fields.map((f) => `${f.name}: ${f.money ? armKeyType(f.money) : "unknown"}`).join("; ")} }`;
  return k.optional ? `${base} | null | undefined` : base;
}

/** The success answer of an expected-failure handler, at the route's success
 *  status, from `handlerResult`: a
 *  success arm holding a `money` or `datetime` position is re-encoded to its
 *  wire spelling first, as an operation route's union answer does. */
function entrySuccessAnswer(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  status: number,
  v = "handlerResult",
): string[] {
  const t = h.returnType;
  if (t?.kind !== "union") return [];
  const successName = opUnionResponses(t.variants, ctx).successName;
  const cast = `z.infer<typeof ${successName}>`;
  return [
    ...unionArmAnswers(h, ctx, v, cast, status),
    `    return __c.json(${v} as unknown as ${cast}, ${status});`,
  ];
}

/** The per-arm answers of a union return: each success arm holding an encoded
 *  position answers its re-encoded record.  The result is the dispatch's
 *  untyped record, so an arm's positions are read through their domain types. */
function unionArmAnswers(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  v: string,
  cast: string,
  status: number | string,
): string[] {
  const t = h.returnType;
  if (t?.kind !== "union") return [];
  const out: string[] = [];
  for (const arm of unionMoneyArms(t.variants, ctx)) {
    const keys = arm.keys.filter(tsNeedsEncode);
    if (keys.length === 0) continue;
    out.push(`    if (${v}.type === ${JSON.stringify(arm.tag)}) {`);
    out.push(
      `      const __arm = ${v} as typeof ${v} & { ${keys.map((k) => `${k.key}: ${armKeyType(k)}`).join("; ")} };`,
      `      return __c.json({ ...${v}, ${keys.map((k) => tsMoneyEntry(k, "__arm")).join(", ")} } as unknown${cast === "unknown" ? "" : ` as ${cast}`}, ${status});`,
    );
    out.push(`    }`);
  }
  return out;
}

/** The answer of a union-returning handler with no failure arm: each arm
 *  holding an encoded position is re-encoded, the rest answer as they are.
 *  `undefined` when no arm needs encoding. */
function unionPlainAnswer(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  value: string,
  status: number | string,
): string[] | undefined {
  const arms = unionArmAnswers(h, ctx, "__union", "unknown", status);
  if (arms.length === 0) return undefined;
  return [
    `    const __union = ${value} as { type: string } & Record<string, unknown>;`,
    ...arms,
    `    return __c.json(__union as unknown, ${status});`,
  ];
}

/** Build the per-api router file (`http/<api>-routes.ts`) for an api whose
 *  `route` list resolves to at least one hosted handler.  Returns `undefined`
 *  when no route resolves (all targets non-hosted / unresolved) so the caller
 *  emits nothing.  Imports are derived by intersection with the emitted body
 *  text (per the generated-code Biome dead-import gate). */
export function buildExplicitRoutesFile(
  api: Pick<ApiIR, "name" | "routeStatuses">,
  routes: readonly RouteIR[],
  contexts: readonly EnrichedBoundedContextIR[],
  /** resourceName → sourceType, so a handler body's resource-ops can import
   *  their `<resource>$<verb>` helpers from `../resources/<sourceType>` — the
   *  same map (and the same derivation) the workflow leg gets.  Defaulted so a
   *  caller with no system context stays byte-identical. */
  resourceSourceTypes: Map<string, string> = new Map(),
  /** `persistence: mikroorm` — the router's `db` is an `EntityManager`, whose
   *  transaction seam is `transactional`, not drizzle's `transaction`. */
  usingMikro = false,
  /** The hosting deployable: the hand-written handler's plan reads it to
   *  decide whether the caller is on `ctx`. */
  hatchHost: HatchHost | undefined = undefined,
  /** The system and deployable the routes are served on (the by-id cache). */
  cacheHost: CacheHost | undefined = undefined,
  /** `--trace`: the routes log `wire_in` / `wire_out` (`emitRouteHandler`). */
  emitTrace = false,
  /** Each record a send or a route dispatches (`<context>.<record>`), the
   *  workflow starts' among them. */
  sentRecords: ReadonlyMap<string, SentRecord> = new Map(),
): string | undefined {
  const byName = new Map(contexts.map((c) => [c.name, c] as const));
  const routeBlocks: string[][] = [];
  const dispatchBlocks: DispatchBlock[] = [];
  const unionDecls: string[] = [];
  const unionSeen = new Set<string>();
  // Body params seed the VO/enum wire-schema closure below: every body param
  // whose type resolves to a value object / enum is rendered by `zodFor` as a
  // bare `<Name>Schema` reference, so that schema must be declared in-scope.
  const bodySchemaSeeds: TypeIR[] = [];
  // Whole transport records a body carries, each declared as its own schema.
  const bodyRecords = new Map<string, { record: PayloadIR; ctx: EnrichedBoundedContextIR }>();
  const seedBody = (t: TypeIR, ctx: EnrichedBoundedContextIR): void => {
    const record = wholeRecord(t, ctx);
    if (!record) {
      bodySchemaSeeds.push(t);
      return;
    }
    bodyRecords.set(record.name, { record, ctx });
    bodySchemaSeeds.push(...recordFieldSeeds(record, ctx));
  };
  // Entity-return response schemas (`<Entity>Response`) → the aggregate routes
  // file that exports them (the same import `http/views.ts` uses), so the typed
  // 200 body resolves in-scope without re-declaring the composite schema.
  const responseImports = new Map<string, string>();
  // The `<Carrier>Paged` schemas no aggregate routes file exports.
  const pagedDeclared = new Set<string>();
  const pagedDecls: string[] = [];
  // The derived routers' request components (`Create<Agg>Request`,
  // `<Op><Agg>Request`) a route's body names, with the file that declares each.
  const requestImports = new Map<string, string>();
  // Resource-op verb helpers a routed handler body calls: `../resources/<st>`
  // module → the `<resource>$<verb>` names to import from it.
  const resourceHelperByModule = new Map<string, Set<string>>();
  /** Typed in-system api helpers (`<resource>$<operationId>`) — one module. */
  const apiHelpers = new Set<string>();
  const collectResourceHelpers = (calls: ResourceCalls): void => {
    for (const op of calls.remoteApiOps) apiHelpers.add(`${op.resourceName}$${op.operationId}`);
    for (const op of calls.resourceOps) {
      const sourceType = resourceSourceTypes.get(op.resourceName);
      if (!sourceType) continue;
      const mod = resourceModule(sourceType);
      const set = resourceHelperByModule.get(mod) ?? new Set<string>();
      set.add(`${op.resourceName}$${op.verb}`);
      resourceHelperByModule.set(mod, set);
    }
  };
  for (const r of routes) {
    const resolved = resolveRoute(r, byName);
    if (!resolved) continue;
    const ctx = resolved.context;
    const h = resolved.routed.handler;
    collectResourceHelpers(resourceCalls(h.statements, [h.returnValue]));
    const inBody = (name: string): boolean => routedParamSource(name, r, false) === "body";
    // Seed the VO/enum wire-schema closure from every body-bound field.  A
    // record param contributes its individual field types (the body deserialises
    // into the record's fields), not the record type itself.
    for (const p of h.params) {
      const rec = requestRecordFor(p.type, ctx);
      if (rec) {
        for (const f of rec.fields) if (inBody(f.name)) seedBody(f.type, ctx);
      } else if (inBody(p.name)) {
        seedBody(p.type, ctx);
      }
    }
    // A single aggregate/entity return (DSL-bodied, wire-projected) imports its
    // `<Entity>Response` from the aggregate routes file so the typed 200 resolves
    // in-scope.  Extern returns aren't wire-projected → stay `z.unknown()`.  Uses
    // the same `returnEntity` the emission does (it normalises a declared
    // `<Agg>Response` return back to the entity), so the import is emitted iff the
    // typed-200 reference is — a raw `wireTypeInfo` here would miss the scaffolded
    // form (return declared as the response record) and drop the import (TS2304).
    // Skip paged returns exactly as the emission does (they dispatch to
    // `emitPagedRunHandler`, keep a `z.unknown()` 200, and would make
    // `returnEntity`'s `wireTypeInfo` throw on the paged generic carrier).
    const pagedOut = h.extern ? undefined : entityPagedReturn(h, ctx);
    if (pagedOut) {
      // The named `<Carrier>Paged` 200 schema: imported from the aggregate routes
      // file that exports it (a derived paged find declares it), else declared in
      // this file over the carrier's response schema.
      const owner = responseEntityOwners(pagedOut.arg, ctx)[0];
      const exported =
        owner &&
        ctx.repositories.some(
          (r) =>
            r.aggregateName === owner.agg &&
            r.finds.some(
              (f) => !f.synthesized && pagedReturn(f.returnType)?.name === pagedOut.name,
            ),
        );
      if (exported) {
        responseImports.set(pagedOut.name, routesModule(owner.agg));
      } else if (!pagedDeclared.has(pagedOut.name)) {
        pagedDeclared.add(pagedOut.name);
        for (const o of responseEntityOwners(pagedOut.arg, ctx)) {
          responseImports.set(o.respName, routesModule(o.agg));
        }
        bodySchemaSeeds.push(pagedOut.arg);
        pagedDecls.push(pagedSchemaDecl(pagedOut.name, zodForResponse(pagedOut.arg, false)));
      }
    }
    const streamOut = h.extern ? undefined : eventStreamPagedReturn(h, ctx);
    if (streamOut && !pagedDeclared.has(streamOut.name)) {
      pagedDeclared.add(streamOut.name);
      for (const m of streamOut.members) {
        if (m.shape !== "record") continue;
        for (const f of m.fields) {
          for (const o of responseEntityOwners(f.type, ctx)) {
            responseImports.set(o.respName, routesModule(o.agg));
          }
          bodySchemaSeeds.push(f.type);
        }
      }
      const arms = unionMemberObjects(
        streamOut.members,
        (f) => zodForResponse(f.type, f.optional),
        zodForResponseInner,
      );
      pagedDecls.push(
        `const ${streamOut.itemName} = ${discriminatedUnionZod(arms)}.openapi("${streamOut.itemName}");`,
        pagedSchemaDecl(streamOut.name, streamOut.itemName),
      );
    }
    if (!h.extern && !(h.returnType && pagedReturn(h.returnType))) {
      const ent = returnEntity(h, ctx);
      if (ent && !ent.isCollection) {
        responseImports.set(ent.respName, `${routesModule(ent.agg)}`);
      }
    }
    const answer = declaredAnswer(h, ctx);
    if (answer?.ts === "never") bodySchemaSeeds.push(...recordAnswerSeeds(h.returnType!, ctx));
    // An expected-failure result's OpenAPI split: the success arms and each
    // error arm's problem body, declared once per file.
    if (h.returnType?.kind === "union" && entryResult(h)) {
      const split = opUnionResponses(h.returnType.variants, ctx);
      const fieldZod = (f: UnionMemberField): string =>
        f.isId ? RESPONSE_UUID : zodForResponse(f.type, f.optional);
      // The success arms' and error arms' own field types need their value-object
      // and enum schemas declared here too.
      // The inlined arms spell `<Entity>Response` for an entity-typed field, so
      // each one is imported from the aggregate routes file that declares it.
      const importEntityResponses = (t: TypeIR): void => {
        for (const o of responseEntityOwners(t, ctx)) {
          responseImports.set(o.respName, routesModule(o.agg));
        }
      };
      for (const m of split.success) {
        if (m.shape === "record") for (const f of m.fields) importEntityResponses(f.type);
        else if (m.shape === "scalar") importEntityResponses(m.type);
      }
      for (const arm of split.errors) for (const f of arm.fields) importEntityResponses(f.type);
      for (const m of split.success) {
        if (m.shape === "record") for (const f of m.fields) bodySchemaSeeds.push(f.type);
        else if (m.shape === "scalar") bodySchemaSeeds.push(m.type);
      }
      for (const arm of split.errors) for (const f of arm.fields) bodySchemaSeeds.push(f.type);
      if (!unionSeen.has(split.successName)) {
        unionSeen.add(split.successName);
        const members = unionMemberObjects(split.success, fieldZod, zodForResponseInner);
        unionDecls.push(
          `const ${split.successName} = ${discriminatedUnionZod(members)}.openapi("${split.successName}");`,
        );
      }
      for (const arm of split.errors) {
        if (unionSeen.has(arm.problemName)) continue;
        unionSeen.add(arm.problemName);
        const fields = arm.fields.map((f) => `${f.name}: ${fieldZod(f)}`).join(", ");
        unionDecls.push(
          `const ${arm.problemName} = ${T.ProblemDetails}.extend({ ${fields} }).openapi("${arm.problemName}");`,
        );
      }
    }
    const idOf = routeSuccess(api, r, h).idOf;
    if (idOf && !unionSeen.has(`Create${idOf}Response`)) {
      unionSeen.add(`Create${idOf}Response`);
      unionDecls.push(
        `const Create${idOf}Response = z.object({ id: ${RESPONSE_UUID} }).openapi("Create${idOf}Response");`,
      );
    }
    const routedStart = resolved.routed.kind === "command" ? resolved.routed.start : undefined;
    const startDispatch = routedStart
      ? sentRecords.get(`${routedStart.context}.${routedStart.record}`)
      : undefined;
    if (routedStart && !startDispatch) {
      throw new Error(`route ${r.method} ${r.path}: workflow start has no dispatch entry`);
    }
    routeBlocks.push(
      emitRouteHandler(
        api,
        r,
        h,
        ctx,
        usingMikro,
        dispatchBlocks,
        hatchHost,
        requestImports,
        cacheHost,
        emitTrace,
        routedStart && startDispatch
          ? {
              dispatch: startDispatch,
              whole:
                h.params.length === 1 &&
                h.params[0]!.type.kind === "entity" &&
                h.params[0]!.type.name === routedStart.record,
            }
          : undefined,
        sentRecords,
      ),
    );
  }
  if (routeBlocks.length === 0) return undefined;

  // Wire-schema declarations for every VO / enum a body param references
  // (transitively, through a VO's own fields).  Same machinery the aggregate
  // (`routes-builder`) and workflow (`workflow-builder`) routers use — without
  // these, the request `z.object({ amount: MoneySchema, … })` names an
  // undeclared symbol and the generated project fails `tsc` (TS2304).  Enums
  // travel as strings (`z.enum`); value objects emit through `emitWireSchema`.
  const allVOs = contexts.flatMap((c) => c.valueObjects);
  const allEnums = contexts.flatMap((c) => c.enums);
  const reachable = collectReachableTypes(bodySchemaSeeds, allVOs);
  const dedupeByName = <T extends { name: string }>(items: T[]): T[] => {
    const seen = new Map<string, T>();
    for (const it of items) if (!seen.has(it.name)) seen.set(it.name, it);
    return [...seen.values()];
  };
  const usedEnums: EnumIR[] = dedupeByName(allEnums.filter((e) => reachable.enums.has(e.name)));
  // Dependency order — see `collectUsedValueObjects` in routes-builder.ts.
  const usedVOs: ValueObjectIR[] = orderValueObjectsByDependency(
    dedupeByName(allVOs.filter((v) => reachable.valueObjects.has(v.name))),
  );
  const schemaDecls: string[] = [];
  for (const e of usedEnums) {
    const values = e.values.map((v) => `"${v}"`).join(", ");
    schemaDecls.push(`const ${e.name}Schema = z.enum([${values}]).openapi("${e.name}");`);
  }
  for (const vo of usedVOs) {
    schemaDecls.push(
      ...emitWireSchema(
        `const ${vo.name}Schema`,
        `${vo.name}`,
        voSchemaFields(vo),
        vo.invariants,
        new Set(voSchemaFields(vo).map((f) => f.name)),
      ),
    );
  }
  for (const { record, ctx } of bodyRecords.values())
    schemaDecls.push(recordSchemaDecl(record, ctx));
  // A union's arms name the enum and value-object schemas, so they are
  // declared after them (a `const` is unusable before its declaration).  An
  // arm holding a provenanced field names the shared lineage schema.
  if (unionDecls.some((d) => /\bProvenanceLineage\b/.test(d))) {
    schemaDecls.push(PROVENANCE_LINEAGE_DECL);
  }
  schemaDecls.push(...unionDecls, ...pagedDecls);

  const fn = `${DOMAIN_NAMES.ts.stem(api.name)}Routes`;
  const body: string[] = [];
  // Signature — the route bodies reference `db`/`events`; underscore either if
  // the emitted body never does (keeps the generated-code lint clean).
  const routesText = routeBlocks.flat().join("\n");
  const usesDb = /\bdb\b/.test(routesText);
  const usesEvents = /\bevents\b/.test(routesText);
  body.push(`export function ${fn}(`);
  body.push(
    `  ${usesDb ? "db" : "_db"}: ${usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`},`,
  );
  body.push(`  ${usesEvents ? "events" : "_events"}: ${TT.DomainEventDispatcher},`);
  body.push(`): ${T.OpenAPIHono} {`);
  body.push(`  const app = newApp();`);
  body.push("");
  for (const block of routeBlocks) {
    body.push(...block.map((l) => `  ${l}`));
    body.push("");
  }
  // The ladder every domain router shares (`error-ladder.ts`).  This file
  // serves routes of possibly several contexts, and every context carries the
  // same app-wide status fold, so the first is representative.  An unfilled
  // extern handler stub, or an extern operation a handler calls, throws
  // `NotImplementedError`: the implementation is absent (501), not a server
  // fault.
  const ladderAggregates = contexts.flatMap((c) => c.aggregates);
  body.push(
    ...errorLadderLines({
      aggregates: ladderAggregates,
      contexts,
      externBody: raisesNotImplemented(
        ladderAggregates,
        contexts.flatMap((c) => [...(c.commandHandlers ?? []), ...(c.queryHandlers ?? [])]),
      ),
      referencedDelete: handlersDeleteRows(contexts),
      rateLimited: contexts.some((c) => rateLimitsOf(c).length > 0),
    }),
  );
  body.push("");
  body.push(`  return app;`);
  body.push(`}`);
  // Derive imports from what the body actually references (string contents
  // stripped so `.openapi("Name")`-style literals don't count as refs).
  const rawBodyStr = body.join("\n");
  const stripLiterals = (src: string): string => blankTsLiterals(src);
  const bodyStr = stripLiterals(rawBodyStr);
  // The declared schemas (an inlined union arm names `<Entity>Response`) reference
  // imports as much as the route bodies do.
  const importScanStr = stripLiterals([...schemaDecls, rawBodyStr].join("\n"));
  const hasRef = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(importScanStr);
  // The names a model type can also take are referenced through their symbols
  // (`ts-symbols.ts`): an import scan reads them off the spelled text.
  const symbolStr = stripLiterals(spellMarkers(rawBodyStr));
  const hasSymbolRef = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(symbolStr);

  const bodyImports = handlerBodyImports(
    bodyStr,
    symbolStr,
    contexts,
    usingMikro,
    resourceHelperByModule,
    apiHelpers,
  );

  const imports: string[] = [];
  imports.push("// Auto-generated.  Do not edit by hand.");
  imports.push(`import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";`);
  // A money-typed VO field or path param renders (via `zodFor`) as
  // `moneySchema` (the shared Decimal parse chain), which lives in the helpers
  // module, not this file.
  if (schemaDecls.some((l) => /\bmoneySchema\b/.test(l)) || /\bmoneySchema\b/.test(bodyStr)) {
    imports.push(`import { moneySchema } from "${NODE_MODULES.libSchemas}";`);
  }
  const problemNamed = [
    /\bframeworkProblemBody\b/.test(bodyStr) ? "frameworkProblemBody" : null,
    hasSymbolRef("ProblemDetails") ? "ProblemDetails" : null,
    hasSymbolRef("UuidString") ||
    stripLiterals(spellMarkers(schemaDecls.join("\n"))).includes("UuidString")
      ? "UuidString"
      : null,
    "newApp",
    /\bproblemParams\(/.test(bodyStr) ? "problemParams" : null,
    /\brequireJsonContentType\(/.test(bodyStr) ? "requireJsonContentType" : null,
    /\bversionETag\(/.test(bodyStr) ? "versionETag" : null,
    /\bdomainFloorProblem\(/.test(bodyStr) ? "domainFloorProblem" : null,
    /\breadRawBody\(/.test(bodyStr) ? "readRawBody" : null,
    /\breadPart\(/.test(bodyStr) ? "readPart" : null,
    /\breplyWith\(/.test(bodyStr) ? "replyWith" : null,
  ].filter((n): n is string => n !== null);
  imports.push(`import { ${problemNamed.join(", ")} } from "${NODE_MODULES.problemDetails}";`);
  if (hasSymbolRef("HTTPException"))
    imports.push(`import { HTTPException } from "hono/http-exception";`);
  imports.push(tsImportSlot(barrel("ids")));
  imports.push(...bodyImports.errors, ...bodyImports.events, ...bodyImports.db);
  // The `dispatch<Record>` entries a route calls live in their context's
  // dispatch module, one per context.
  const dispatchByModule = new Map<string, Set<string>>();
  for (const b of dispatchBlocks) {
    const mod = dispatchModule(b.context);
    dispatchByModule.set(mod, (dispatchByModule.get(mod) ?? new Set()).add(b.fn));
  }
  for (const [mod, fns] of [...dispatchByModule].sort(([a], [b]) => (a < b ? -1 : 1))) {
    imports.push(`import { ${[...fns].sort().join(", ")} } from "${mod}";`);
  }
  // Typed-200 response schemas, imported from their aggregate routes file (the
  // `http/views.ts` pattern).  Guarded by an actual reference so the generated
  // dead-import gate stays clean.
  const byModule = new Map<string, string[]>();
  for (const [name, module] of [...responseImports, ...requestImports].sort()) {
    if (hasRef(name)) byModule.set(module, [...(byModule.get(module) ?? []), name]);
  }
  for (const [module, names] of byModule) {
    imports.push(`import { ${names.join(", ")} } from "${module}";`);
  }
  imports.push(
    ...bodyImports.aggs,
    ...bodyImports.repos,
    ...bodyImports.valueObjects,
    ...bodyImports.services,
    ...bodyImports.resources,
  );

  const schemaSection = schemaDecls.length > 0 ? [...schemaDecls, ""] : [];
  return dropUnusedModuleDecls(`${[...imports, "", ...schemaSection, ...body].join("\n")}\n`);
}

/** The handlers of `ctx` a record is dispatched to: the ones whose request
 *  record they are the one catcher of (a paged handler has no dispatch entry). */
function dispatchedHandlers(ctx: EnrichedBoundedContextIR): Handler[] {
  return [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].filter(
    (h) =>
      !(h.returnType && pagedReturn(h.returnType)) && dispatchedRecord(ctx, h.name) !== undefined,
  );
}

/** The `dispatch<Record>` entries of one context, in handler order. */
function contextDispatchBlocks(
  ctx: EnrichedBoundedContextIR,
  usingMikro: boolean,
  hatchHost: HatchHost | undefined,
  records: ReadonlyMap<string, SentRecord>,
): { handler: Handler; block: DispatchBlock }[] {
  return dispatchedHandlers(ctx).map((h) => {
    const sink: DispatchBlock[] = [];
    const isQuery = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR);
    // The route text is discarded: only the handler body, spliced out into the
    // dispatch entry, is kept.
    emitRouteHandler(
      { name: "", routeStatuses: {} },
      {
        method: isQuery ? "GET" : "POST",
        path: "/",
        binding: { kind: "handler", context: ctx.name, handler: h.name },
      },
      h,
      ctx,
      usingMikro,
      sink,
      hatchHost,
      undefined,
      undefined,
      false,
      undefined,
      records,
    );
    const block = sink[0];
    if (sink.length !== 1 || block?.record !== dispatchedRecord(ctx, h.name)?.record) {
      throw new Error(`handler '${h.name}' is a bus entry but emitted no dispatch function`);
    }
    return { handler: h, block };
  });
}

/** `http/<context>-dispatch.ts`: one `dispatch<Record>` per request record
 *  the context's handlers are the one catcher of, whether or not a route sends
 *  it, with the record's type.  Undefined when the context has none. */
export function buildContextDispatchFile(
  ctx: EnrichedBoundedContextIR,
  contexts: readonly EnrichedBoundedContextIR[],
  resourceSourceTypes: Map<string, string>,
  usingMikro: boolean,
  hatchHost: HatchHost | undefined = undefined,
  /** The context's database, on a deployable with several (`ownHandle`). */
  database?: string,
  sentRecords: ReadonlyMap<string, SentRecord> = new Map(),
): { path: string; content: string; entries: DispatchBlock[] } | undefined {
  const blocks = contextDispatchBlocks(ctx, usingMikro, hatchHost, sentRecords);
  if (blocks.length === 0) return undefined;
  const resourceHelperByModule = new Map<string, Set<string>>();
  const apiHelpers = new Set<string>();
  for (const { handler: h } of blocks) {
    const calls = resourceCalls(h.statements, [h.returnValue]);
    for (const op of calls.remoteApiOps) apiHelpers.add(`${op.resourceName}$${op.operationId}`);
    for (const op of calls.resourceOps) {
      const sourceType = resourceSourceTypes.get(op.resourceName);
      if (!sourceType) continue;
      const mod = resourceModule(sourceType);
      const set = resourceHelperByModule.get(mod) ?? new Set<string>();
      set.add(`${op.resourceName}$${op.verb}`);
      resourceHelperByModule.set(mod, set);
    }
  }
  const body = blocks.flatMap(({ block }) => [
    "",
    block.recordDecl,
    "",
    ...(database === undefined ? block.lines : block.onDatabase(database)),
  ]);
  const stripLiterals = (src: string): string => blankTsLiterals(src);
  const bodyStr = stripLiterals(body.join("\n"));
  const bodyImports = handlerBodyImports(
    bodyStr,
    stripLiterals(spellMarkers(body.join("\n"))),
    contexts,
    usingMikro,
    resourceHelperByModule,
    apiHelpers,
  );
  const imports: string[] = ["// Auto-generated.  Do not edit by hand."];
  // The library names a model type can also take (`DomainError`,
  // `NodePgDatabase`, `DomainEventDispatcher`, …) are referenced through their
  // symbols, so the module finalizer imports them under an alias beside a
  // same-named domain type; only the names no model type can take are
  // imported by hand.
  imports.push(
    tsImportSlot(barrel("ids")),
    ...(/\bdeferredDispatcher\(/.test(bodyStr)
      ? [EVENTS_WITH_DEFERRED.replace(", type DomainEventDispatcher", "")]
      : []),
    ...(/\bEvents\./.test(bodyStr) ? [EVENTS_NAMESPACE] : []),
    // The database handle's type is a symbol too; only the schema slot stays.
    ...dbImports(usingMikro).filter((l) => !l.startsWith("import type {")),
    ...bodyImports.aggs,
    ...bodyImports.repos,
    ...bodyImports.valueObjects,
    ...bodyImports.services,
    ...bodyImports.resources,
  );
  return {
    path: contextFiles(ctx.name).dispatch,
    content: `${[...imports, ...body].join("\n")}\n`,
    entries: blocks.map((b) => b.block),
  };
}

/** `<context>/bus.ts`: the context's typed bus.  `send` takes a tagged
 *  request (`{ type: "ShipOrder", record }`) and answers that record's
 *  handler result: one overload per bus entry, over an exhaustive `switch`
 *  whose `never` check fails `tsc` when an entry has no case.  Nothing is
 *  looked up by name at run time. */
export function buildContextBusFile(
  ctx: EnrichedBoundedContextIR,
  entries: readonly DispatchBlock[],
  usingMikro: boolean,
): { path: string; content: string } {
  const usesUser = entries.some((e) => e.usesUser);
  const userType = `import("${authModule("user-types")}").User`;
  const request = (e: DispatchBlock): string => `{ type: "${e.record}"; record: ${e.record} }`;
  const named = entries.flatMap((e) => [e.fn, `type ${e.record}`]).sort();
  const imports = [
    "// Auto-generated.  Do not edit by hand.",
    `import type { DomainEventDispatcher } from "${barrel("events")}";`,
    ...dbImports(usingMikro),
    `import { ${named.join(", ")} } from "${dispatchModule(ctx.name)}";`,
  ];
  const db = usingMikro ? TT.EntityManager : `NodePgDatabase<typeof ${TT.schema}>`;
  const user = usesUser ? `, currentUser?: ${userType}` : "";
  const out: string[] = [...imports, ""];
  const results = tsPrivate("BusResults");
  out.push(`type ${DB} = ${db};`, "");
  out.push(`/** Every request the ${ctx.name} bus accepts, tagged by its record. */`);
  out.push("export type BusRequest =");
  entries.forEach((e, i) => {
    out.push(`  | ${request(e)}${i === entries.length - 1 ? ";" : ""}`);
  });
  out.push("");
  // The result of each record, read off its dispatch function.  `send` answers
  // `BusResults[R["type"]]`, so a caller sees its record's own result type
  // without an overload set (which would declare `send` once per record).
  out.push(`type ${results} = {`);
  for (const e of entries) {
    out.push(`  ${e.record}: Awaited<ReturnType<typeof ${e.fn}>>;`);
  }
  out.push("};", "");
  out.push(
    `export async function send<R extends BusRequest>(db: ${DB}, events: DomainEventDispatcher, request: R${user}): Promise<${results}[R["type"]]> {`,
  );
  out.push(`  const bus: BusRequest = request;`);
  out.push(`  const tag = bus.type;`);
  out.push(`  switch (tag) {`);
  for (const e of entries) {
    out.push(
      `    case "${e.record}":`,
      `      return (await ${e.fn}(db, events, bus.record${e.usesUser ? ", currentUser" : ""})) as ${results}[R["type"]];`,
    );
  }
  out.push(`    default: {`);
  out.push(`      const unreachable: never = tag;`);
  out.push(`      return unreachable;`);
  out.push(`    }`);
  out.push(`  }`);
  out.push(`}`);
  return { path: contextFiles(ctx.name).bus, content: `${out.join("\n")}\n` };
}

/** The database handle's type imports: the `db` parameter's type, and the
 *  schema its `typeof` names (an inline audited op-call's row also inserts
 *  through a schema table, which makes it a value import). */
function dbImports(usingMikro: boolean): string[] {
  return usingMikro
    ? []
    : [
        'import type { NodePgDatabase } from "drizzle-orm/node-postgres";',
        tsImportSlot(barrel("schema")),
      ];
}

/** The import lines a module holding handler bodies derives from what the
 *  body text references, by group, so a routes module and a dispatch module
 *  order them as their own header needs. */
interface BodyImports {
  errors: string[];
  events: string[];
  db: string[];
  aggs: string[];
  repos: string[];
  valueObjects: string[];
  services: string[];
  resources: string[];
}

/** The events-barrel imports a module holding handler bodies writes. */
const EVENTS_WITH_DEFERRED = `import { deferredDispatcher, type DomainEventDispatcher } from "${barrel("events")}";`;
const EVENTS_TYPE_ONLY = `import type { DomainEventDispatcher } from "${barrel("events")}";`;
const EVENTS_NAMESPACE = `import type * as Events from "${barrel("events")}";`;

function handlerBodyImports(
  bodyStr: string,
  /** The body with its symbols spelled: the names a model type can also take
   *  are referenced through their symbols (`ts-symbols.ts`). */
  symbolStr: string,
  contexts: readonly EnrichedBoundedContextIR[],
  usingMikro: boolean,
  resourceHelperByModule: ReadonlyMap<string, ReadonlySet<string>>,
  apiHelpers: ReadonlySet<string>,
): BodyImports {
  const hasRef = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(bodyStr);
  const allAggNames = contexts.flatMap((c) => c.aggregates.map((a) => a.name));
  const aggsReferenced = allAggNames.filter((n) =>
    new RegExp(`\\bnew\\s+${n}\\(|\\b${n}\\.\\w`).test(bodyStr),
  );
  const reposReferenced = allAggNames.filter((n) =>
    new RegExp(`\\bnew\\s+${n}Repository\\(`).test(bodyStr),
  );
  const voEnumNames = contexts.flatMap((c) => [
    ...valueObjectPool(c).map((v) => v.name),
    ...enumPool(c).map((e) => e.name),
  ]);
  const voEnumReferenced = [...new Set(voEnumNames)].filter(hasRef);
  const errorClasses = [
    "DomainError",
    "AggregateNotFoundError",
    "DisallowedError",
    "ForbiddenError",
    "ExternHandlerError",
    "NotImplementedError",
    "ConcurrencyError",
    "SavePreconditionError",
    "ReferencedInUseError",
  ].filter((name) => new RegExp(`\\b${name}\\b`).test(symbolStr));
  const out: BodyImports = {
    errors: [],
    events: [],
    db: [],
    aggs: [],
    repos: [],
    valueObjects: [],
    services: [],
    resources: [],
  };
  if (errorClasses.length > 0) {
    out.errors.push(`import { ${errorClasses.join(", ")} } from "${NODE_MODULES.errors}";`);
  }
  // An expected-failure handler buffers its aggregate events
  // (`deferredDispatcher`) and may collect workflow emits (`Events.`).
  const usesDeferred = /\bdeferredDispatcher\(/.test(bodyStr);
  const withDeferred = EVENTS_WITH_DEFERRED;
  const typeOnly = EVENTS_TYPE_ONLY;
  const eventsNsLine = EVENTS_NAMESPACE;
  const eventsNs = /\bEvents\./.test(bodyStr) ? `\n${eventsNsLine}` : "";
  out.events.push(`${usesDeferred ? withDeferred : typeOnly}${eventsNs}`);
  out.db.push(...dbImports(usingMikro));
  for (const aggName of [...new Set(aggsReferenced)]) {
    out.aggs.push(`import { ${aggName} } from "${aggregateModule(aggName)}";`);
  }
  for (const aggName of [...new Set(reposReferenced)]) {
    out.repos.push(`import { ${aggName}Repository } from "${repositoryModule(aggName)}";`);
  }
  if (voEnumReferenced.length > 0) {
    out.valueObjects.push(
      `import { ${voEnumReferenced.join(", ")} } from "${barrel("value-objects")}";`,
    );
  }
  // Domain-service namespaces a handler body calls (`Registration.…`), imported
  // from the generated `domain/services.ts`.
  const servicesReferenced = [
    ...new Set(contexts.flatMap((c) => c.domainServices.map((sv) => sv.name))),
  ].filter((n) => new RegExp(`\\b${n}\\.\\w`).test(bodyStr));
  if (servicesReferenced.length > 0) {
    out.services.push(
      `import { ${servicesReferenced.sort().join(", ")} } from "${barrel("services")}";`,
    );
  }
  // Resource-op verb helpers, grouped by client module, one named import per
  // (resource, verb) the handler bodies actually call.
  for (const [mod, helpers] of [...resourceHelperByModule].sort(([a], [b]) => (a < b ? -1 : 1))) {
    out.resources.push(`import { ${[...helpers].sort().join(", ")} } from "${mod}";`);
  }
  if (apiHelpers.size > 0) {
    out.resources.push(
      `import { ${[...apiHelpers].sort().join(", ")} } from "${resourceModule("api-clients")}";`,
    );
  }
  return out;
}

/** An extern handler's declared result, as its contract spells it.  A
 *  `T or E` result is the tagged union an operation returns: each variant's
 *  fields inline beside its `type`. */
function externResultTs(h: Handler, ctx: EnrichedBoundedContextIR): string {
  return h.returnType ? renderOperationReturnType(h.returnType, ctx) : "void";
}

/** The generated types of one hand-written handler body
 *  (`<context>/<kebab>-handler-contract.ts`): its `ctx`, request and result.
 *  Regenerated on every build, so a model change reaches the user's body as
 *  these types. */
function renderExternHandlerContract(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  hatchHost: HatchHost | undefined,
): string {
  const contract = renderHatchContract(h, handlerHatch(h, ctx, hatchHost)!, ctx);
  const spell = (text: string): string => spellModelTypes(text, modelTypeModules(ctx));
  return `// Auto-generated.  Do not edit by hand.
// The types of the hand-written body of \`${ctx.name}.${h.name}\`
// (\`${handlerKebab(h.name)}-handler-impl.ts\`).
${tsImportSlot(barrel("ids"))}

${contract.decl}

export type ${hatchRequestName(h)} = ${spell(contract.requestType)};

export type ${hatchResultName(h)} = ${spell(externResultTs(h, ctx))};
`;
}

/** `<context>/record-types.ts`: the records the context's handler contracts
 *  name, and the records those name.  Undefined when they name none. */
function renderRecordTypes(
  ctx: EnrichedBoundedContextIR,
  contracts: readonly string[],
): string | undefined {
  const decls = recordDecls(ctx);
  const modules = modelTypeModules(ctx);
  const own = contextModules(ctx.name).recordTypes;
  const named = new Set<string>();
  const visit = (text: string): void => {
    for (const [name, decl] of decls) {
      if (named.has(name) || !text.includes(refType(tsNamed(own, name)))) continue;
      named.add(name);
      visit(spellModelTypes(decl.slice(decl.indexOf(name) + name.length), modules));
    }
  };
  for (const c of contracts) visit(c);
  if (named.size === 0) return undefined;
  const body = [...decls]
    .filter(([name]) => named.has(name))
    .map(([name, decl]) => {
      const at = decl.indexOf(name) + name.length;
      return decl.slice(0, at) + spellModelTypes(decl.slice(at), modules);
    });
  return `// Auto-generated.  Do not edit by hand.
// The plain object shapes of the records this context's hand-written handler
// bodies take and answer: a record has no domain class on this backend.
${tsImportSlot(barrel("ids"))}

${body.join("\n")}
`;
}

/** Render one extern handler's scaffold-once impl module.  The generated route
 *  (or its `dispatch<Record>` entry) imports `<camelName>Impl` and calls it as
 *  `(request, ctx)` inside the wrapper `handlerHatch` describes; this file is
 *  the user's — Loom writes it once (the `loom:scaffold-once` marker on line 1
 *  tells the CLI writer to PRESERVE it on regen), and the default body throws
 *  loudly so a forgotten implementation answers 501 (the message naming the
 *  file goes to the log), not a silent no-op.  Its types are the generated
 *  contract module's. */
function renderExternHandlerImpl(h: Handler, ctx: EnrichedBoundedContextIR): string {
  const kind = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR)
    ? "queryHandler"
    : "commandHandler";
  const throwMsg = `extern ${kind} '${h.name}' is not implemented — fill in ${externImplFilePath(ctx.name, h.name)}`;
  const types = [hatchCtxName(h), hatchRequestName(h), hatchResultName(h)];
  return `// This file is yours: it is written only when it is missing, and
// regeneration never overwrites it, so your implementation survives.
// Replace the \`throw\` with the extern handler's real logic
// (the one external-service call this handler wraps).  \`ctx\` is what the
// generated wrapper gives it.  Its types, and the request's and result's, are
// generated from the model in ./${handlerKebab(h.name)}-handler-contract.ts.
import { NotImplementedError } from "${NODE_MODULES.errors}";
import type { ${types.join(", ")} } from "${contextModules(ctx.name).handlerContract(handlerKebab(h.name))}";

export async function ${externImplFn(h.name)}(request: ${hatchRequestName(h)}, ctx: ${hatchCtxName(h)}): Promise<${hatchResultName(h)}> {
  throw new ${T.NotImplementedError}(${JSON.stringify(throwMsg)});
}
`;
}

/** Emit, for every extern `commandHandler` / `queryHandler` in a context, the
 *  generated contract module and the scaffold-once impl module
 *  (`<context>/<kebab>-handler-impl.ts`), plus the record types the contracts
 *  name.  A no-op for a context with no extern handler. */
export function emitExternHandlerImpls(
  ctx: EnrichedBoundedContextIR,
  out: Map<string, string>,
  hatchHost: HatchHost | undefined = undefined,
): void {
  const contracts: string[] = [];
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    if (!h.extern) continue;
    const contract = renderExternHandlerContract(h, ctx, hatchHost);
    contracts.push(contract);
    out.set(contextFiles(ctx.name).handlerContract(handlerKebab(h.name)), contract);
    out.set(
      externImplFilePath(ctx.name, h.name),
      hatchStub(renderExternHandlerImpl(h, ctx), `${ctx.name}.${h.name}`),
    );
  }
  const records = renderRecordTypes(ctx, contracts);
  if (records !== undefined) out.set(contextFiles(ctx.name).recordTypes, records);
}

/** The projection a handler's declared return names (`P`, `P?` or `P[]`), if any. */
function projectionReturn(
  h: Handler,
): { name: string; many: boolean; optional: boolean } | undefined {
  const optional = h.returnType?.kind === "optional";
  const rt = h.returnType?.kind === "optional" ? h.returnType.inner : h.returnType;
  const el = rt?.kind === "array" ? rt.element : rt;
  if (el?.kind !== "entity" || el.declKind !== "projection") return undefined;
  return { name: el.name, many: rt?.kind === "array", optional };
}

/** `v` spelled on the wire when the handler answers a scalar `money` or
 *  `datetime`: the fixed money scale (RS-12) and the canonical instant
 *  (RS-4/RS-38), as an operation route's scalar return answers.  A JS `Date`
 *  serializes through `toISOString()`, which pads a whole second to `.000`,
 *  and decimal.js `.toJSON()` drops trailing zeros: neither is the wire
 *  spelling.  Any other answer is `v` as it is.  The body builds the answer
 *  once, so a route that dispatches into the body answers it as it is. */
function encodedScalar(t: TypeIR | undefined, v: string): string {
  const scalar = t?.kind === "optional" ? t.inner : t;
  if (scalar?.kind !== "primitive") return v;
  if (scalar.name === "money") {
    return `(${v} === null ? null : ${numericEncode(TS_NUMERIC, "money", "dto-map", v)})`;
  }
  if (scalar.name === "datetime") return `(${v} === null ? null : ${tsInstantWire(v)})`;
  return v;
}

/** Whether a route's 200/201 body is a JSON object (`wire_out` logs its keys;
 *  an array or a scalar has none worth logging). */
function answersObject(h: Handler, body: string): boolean {
  if (body === "id-object") return true;
  const t = h.returnType?.kind === "optional" ? h.returnType.inner : h.returnType;
  return t?.kind === "entity";
}

/** `return __c.json(<expr>, <status>)`, preceded under `--trace` by the
 *  `wire_out` line naming the answer's keys.  The answer is bound once so the
 *  log reads the value the route sends. */
function traceAnswer(trace: boolean, expr: string, status: number | string): string[] {
  if (!trace) return [`    return __c.json(${expr}, ${status});`];
  return [
    `    const __wire = ${expr};`,
    `    ${renderHonoLogCall("wireOut", "keys: Object.keys(__wire as Record<string, unknown>)", "__c")}`,
    `    return __c.json(__wire, ${status});`,
  ];
}

/** The zod schema of a paged route's `sort` parameter: its column set when
 *  the run reads an aggregate, else any string. */
function sortZod(columns: readonly string[] | undefined): string {
  return columns ? `z.enum(${JSON.stringify(columns).replace(/,/g, ", ")})` : "z.string()";
}
