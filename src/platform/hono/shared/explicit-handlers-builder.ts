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
// The answer: a body ends in a serialized value (`handler-answer.ts`), and the
// route alone sends it, so a body runs unchanged inside a transaction or as a
// `dispatch<Record>` entry.  A scaffolded read declares `<Agg>Response` and its
// body answers the entity; `normalizeHandlerReturn` maps the one to the other.
//
// 200-body typing: a handler that returns a SINGLE aggregate/entity types its 200
// as that entity's `<Agg>Response`, imported from the aggregate's own routes file
// (registered there once, so the spec keeps one `$ref`).  A plain scalar or a
// declared record types its 200 too (`declaredAnswer`).  Any other return keeps
// a loose schema.
// ---------------------------------------------------------------------------

import { spellMarkers } from "../../../generator/_imports/symbol.js";
import { tsImportSlot } from "../../../generator/_imports/ts.js";
import {
  discriminatedUnionZod,
  opUnionResponses,
  type UnionMemberField,
  unionMemberObjects,
} from "../../../generator/_payload/union-wire.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import {
  barrel,
  dispatchModule,
  NODE_MODULES,
  resourceModule,
  routesModule,
} from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { HatchHost } from "../../../ir/plan/handler-hatch.js";
import { type ResourceCalls, resourceCalls } from "../../../ir/plan/index.js";
import { rateLimitsOf } from "../../../ir/plan/rate-limit.js";
import { handlersDeleteRows } from "../../../ir/plan/referenced-delete.js";
import { resolveRoute } from "../../../ir/plan/route-handler.js";
import { routeSuccess } from "../../../ir/plan/route-success.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  ApiIR,
  EnrichedBoundedContextIR,
  EnumIR,
  PayloadIR,
  RouteIR,
  TypeIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { entryResult } from "../../../ir/util/entry-result.js";
import { requestRecordFor } from "../../../ir/util/handler-contracts.js";
import {
  collectReachableTypes,
  orderValueObjectsByDependency,
} from "../../../ir/util/reachable-types.js";
import { wholeRecord } from "../../../ir/util/request-record.js";
import { routedParamSource } from "../../../ir/util/routed-handler.js";
import { blankTsLiterals, dropUnusedModuleDecls } from "../../../util/ts-scan.js";
import { errorLadderLines, raisesNotImplemented } from "./error-ladder.js";
import type { DispatchBlock } from "./explicit-handlers/dispatch.js";
import { handlerBodyImports } from "./explicit-handlers/dispatch-files.js";
import {
  declaredAnswer,
  entityPagedReturn,
  eventStreamPagedReturn,
  pagedSchemaDecl,
  responseEntityOwners,
  returnEntity,
} from "./explicit-handlers/responses.js";
import { emitRouteHandler } from "./explicit-handlers/route.js";
import type { CacheHost } from "./explicit-handlers/shared.js";
import { answeredFieldTypes } from "./handler-answer.js";
import { recordFieldSeeds, recordSchemaDecl } from "./record-body.js";
import {
  emitWireSchema,
  RESPONSE_UUID,
  zodForResponse,
  zodForResponseInner,
} from "./routes-builder.js";
import { PROVENANCE_LINEAGE_DECL, voSchemaFields } from "./wire-schema-decls.js";
import type { SentRecord } from "./workflow-send-builder.js";

export type { DispatchBlock } from "./explicit-handlers/dispatch.js";
export {
  buildContextBusFile,
  buildContextDispatchFile,
} from "./explicit-handlers/dispatch-files.js";
export { emitExternHandlerImpls } from "./explicit-handlers/extern-files.js";
export { pathParamZod } from "./explicit-handlers/request.js";
export { routedProblemResponseLines } from "./explicit-handlers/responses.js";
export type { CacheHost } from "./explicit-handlers/shared.js";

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
    if (answer?.ts === "never") bodySchemaSeeds.push(...answeredFieldTypes(h.returnType!, ctx));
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
    schemaDecls.push(...PROVENANCE_LINEAGE_DECL.lines);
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
    /\bproblemParams\(/.test(symbolStr) ? "problemParams" : null,
    /\brequireJsonContentType\(/.test(bodyStr) ? "requireJsonContentType" : null,
    /\bversionETag\(/.test(bodyStr) ? "versionETag" : null,
    /\bdomainFloorProblem\(/.test(symbolStr) ? "domainFloorProblem" : null,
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
