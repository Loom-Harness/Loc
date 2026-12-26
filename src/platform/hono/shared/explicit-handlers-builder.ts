// ---------------------------------------------------------------------------
// Explicit application/transport layer → Hono emission
// (unfoldable-api-derivation.md, Layers 3-4; A2 slice — the Hono sibling of the
// .NET A1 emitter in src/generator/dotnet/explicit-handlers-emit.ts).
//
// Reads the explicit `commandHandler` / `queryHandler` context members and the
// `route <METHOD> "<path>" -> <Ctx>.<Handler>` api bindings and emits one
// per-served-api router file:
//
//   commandHandler / queryHandler + route <M> <p> → an `serve(app, createRoute
//     ({ method, path, ... }), async (__c) => { ... })` route whose body
//     runs the handler's workflow-statement body directly.
//
// PARALLEL emitter (like the .NET one): it reuses the Hono workflow body
// renderer (`honoWorkflowStmtTarget` + `renderExprWithParams` +
// `collectReposForWorkflow`, exported from workflow-builder.ts) but writes its
// own router shell, so the shipped workflow emitter stays byte-identical.  Hono
// has no mediator seam, so — unlike .NET, which emits `ICommand`/`IQuery`
// records + handler classes — each handler's logic is emitted DIRECTLY as an
// `serve(app, …)` route: bind the wire-coerced params to locals, construct repos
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
// 200-body typing: every answer declares the schema of its type (`answerZod`).  An
// aggregate or part is its `<Entity>Response`, imported from the aggregate's own
// routes file (registered there once, so the spec keeps one `$ref`).
// ---------------------------------------------------------------------------

import { readsLocalName } from "../../../generator/_imports/symbol.js";
import {
  declareLocals,
  type TsDeclaration,
  tsDeclSlot,
  tsImportSlot,
} from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import {
  apiFiles,
  barrel,
  dispatchModule,
  NODE_MODULES,
} from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import type { HatchHost } from "../../../ir/plan/handler-hatch.js";
import { rateLimitsOf } from "../../../ir/plan/rate-limit.js";
import { handlersDeleteRows } from "../../../ir/plan/referenced-delete.js";
import { resolveRoute } from "../../../ir/plan/route-handler.js";
import { inMatchOrder } from "../../../ir/plan/route-order.js";
import { routeSuccess } from "../../../ir/plan/route-success.js";
import type {
  ApiIR,
  EnrichedBoundedContextIR,
  RouteIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { entryResult } from "../../../ir/util/entry-result.js";
import { requestRecordFor } from "../../../ir/util/handler-contracts.js";
import { wholeRecord } from "../../../ir/util/request-record.js";
import { dropUnusedModuleDecls } from "../../../util/ts-scan.js";
import { errorLadderLines, raisesNotImplemented } from "./error-ladder.js";
import { createdIdSchema, failureSchemas, pagedSchema } from "./explicit-handlers/responses.js";
import { emitRouteHandler } from "./explicit-handlers/route.js";
import type { CacheHost } from "./explicit-handlers/shared.js";
import { recordSchema } from "./record-body.js";
import {
  enumSchemaDecls,
  PROVENANCE_LINEAGE_DECL,
  valueObjectSchemaDecls,
} from "./wire-schema-decls.js";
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

/** One exported router of an api's file, and the round it is mounted in. */
export interface ExplicitRouter {
  readonly fn: string;
  readonly round: number;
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
  /** The mount round of each route (`mountRounds`); a round is a router of its
   *  own. */
  roundOf: (route: RouteIR) => number = () => 0,
): { readonly content: string; readonly routers: readonly ExplicitRouter[] } | undefined {
  const byName = new Map(contexts.map((c) => [c.name, c] as const));
  const rounds = new Map<number, string[][]>();
  // The schemas the routes may name beside the model's own.  Each is written iff
  // a route reaches it, so a route offers every one its handler could need.
  const offered = new Map<string, TsDeclaration>();
  const pages = new Map<string, TsDeclaration>();
  const offer = (...decls: readonly TsDeclaration[]): void => {
    for (const d of decls) if (!offered.has(d.name)) offered.set(d.name, d);
  };
  // The router takes the first route that fits a request.
  for (const r of inMatchOrder(routes, (route) => route)) {
    const resolved = resolveRoute(r, byName);
    if (!resolved) continue;
    const ctx = resolved.context;
    const h = resolved.routed.handler;
    // Whole transport records a body carries.
    for (const p of h.params) {
      const fields: readonly { type: TypeIR }[] = requestRecordFor(p.type, ctx)?.fields ?? [p];
      for (const f of fields) {
        const record = wholeRecord(f.type, ctx);
        if (record) offer(recordSchema(record, ctx));
      }
    }
    const paged = h.extern ? undefined : pagedSchema(h, ctx);
    if (paged?.declares) pages.set(paged.declares.name, paged.declares);
    if (h.returnType?.kind === "union" && entryResult(h))
      offer(...failureSchemas(h.returnType.variants, ctx));
    const idOf = routeSuccess(api, r, h).idOf;
    if (idOf) offer(createdIdSchema(idOf));
    const routedStart = resolved.routed.kind === "command" ? resolved.routed.start : undefined;
    const startDispatch = routedStart
      ? sentRecords.get(`${routedStart.context}.${routedStart.record}`)
      : undefined;
    if (routedStart && !startDispatch) {
      throw new Error(`route ${r.method} ${r.path}: workflow start has no dispatch entry`);
    }
    const round = roundOf(r);
    if (!rounds.has(round)) rounds.set(round, []);
    rounds.get(round)!.push(
      emitRouteHandler(
        api,
        r,
        h,
        ctx,
        usingMikro,
        [],
        hatchHost,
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
  if (rounds.size === 0) return undefined;

  const routers = [...rounds.keys()]
    .sort((a, b) => a - b)
    .map((round) => ({
      fn: `${DOMAIN_NAMES.ts.stem(api.name)}Routes${round === 0 ? "" : round + 1}`,
      round,
    }));
  const body: string[] = [];
  for (const { fn, round } of routers) {
    // Signature — the route bodies reference `db`/`events`; underscore either if
    // the emitted body never does (keeps the generated-code lint clean).
    const routeBlocks = rounds.get(round)!;
    const routesText = routeBlocks.flat().join("\n");
    const usesDb = readsLocalName(routesText, "db");
    const usesEvents = readsLocalName(routesText, "events");
    body.push(`export function ${fn}(`);
    body.push(
      `  ${usesDb ? "db" : "_db"}: ${usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`},`,
    );
    body.push(`  ${usesEvents ? "events" : "_events"}: ${TT.DomainEventDispatcher},`);
    body.push(`): ${T.OpenAPIHono} {`);
    body.push(`  const app = ${T.newApp}();`);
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
    body.push("");
  }
  body.pop();
  // Every name another module declares is a reference: the finalizer writes each
  // slot's import from the ones that survive, and each schema a route reaches.
  const lines = [
    "// Auto-generated.  Do not edit by hand.",
    `import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";`,
    tsImportSlot(NODE_MODULES.libSchemas),
    tsImportSlot(NODE_MODULES.problemDetails),
    tsImportSlot("hono/http-exception"),
    tsImportSlot(barrel("ids")),
    tsImportSlot(NODE_MODULES.errors),
    tsImportSlot(barrel("events")),
    tsImportSlot("drizzle-orm/node-postgres"),
    tsImportSlot(barrel("schema")),
    ...contexts.map((c) => tsImportSlot(dispatchModule(c.name))),
    tsImportSlot(barrel("value-objects")),
    tsImportSlot(barrel("services")),
    "",
    tsDeclSlot(enumSchemaDecls(contexts.flatMap((c) => c.enums))),
    tsDeclSlot(valueObjectSchemaDecls(contexts.flatMap((c) => c.valueObjects))),
    tsDeclSlot([PROVENANCE_LINEAGE_DECL, ...offered.values(), ...pages.values()]),
    "",
    ...body,
  ];
  return {
    content: dropUnusedModuleDecls(
      declareLocals(`${lines.join("\n")}\n`, apiFiles(api.name).routes),
    ),
    routers,
  };
}
