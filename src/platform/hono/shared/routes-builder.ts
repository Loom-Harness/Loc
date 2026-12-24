import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsImportSlot, tsNamed, tsNamespace } from "../../../generator/_imports/ts.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { requestComponentNamer } from "../../../generator/_openapi/request-component-names.js";
import {
  PROVENANCED_REQUEST_ERROR,
  provenancedEntries,
} from "../../../generator/_payload/provenanced-wire.js";
import {
  discriminatedUnionZod,
  opUnionResponses,
  type UnionMemberField,
  type UnionMoneyKey,
  unionMemberObjects,
  unionMembers,
  wireSurfaceTypes,
} from "../../../generator/_payload/union-wire.js";
import { camelId, opFind, SCHEMA_NAMES } from "../../../generator/_symbols/plan.js";
import {
  FILE_REF_ZOD,
  isNullishZod,
  nullishZod,
  tsInstantWire,
  tsIntegerRange,
} from "../../../generator/typescript/codec-spelling.js";
import {
  historyMapperName,
  historyNeedsPrincipal,
  historyReaderArgs,
  historyReaderName,
  historySelectStatement,
  renderHistoryEntryMapper,
} from "../../../generator/typescript/emit/audit-history.js";
import { domainServiceNamesInExprs } from "../../../generator/typescript/emit/domain-service.js";
import { HISTORY_ROWS_OF } from "../../../generator/typescript/emit/history-tables.js";
import {
  aggregateModule,
  authModule,
  barrel,
  NODE_MODULES,
  obsModule,
  repositoryModule,
} from "../../../generator/typescript/layout.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import {
  answerHeld,
  heldHistory,
  heldType,
  recordedAnswer,
  recordsRow,
  servedHistoryFunction,
} from "../../../generator/typescript/read-record.js";
import { renderTsExpr } from "../../../generator/typescript/render-expr.js";
import { refsTsSymbol, T, TT } from "../../../generator/typescript/ts-symbols.js";
import { tsNotFoundThrow } from "../../../generator/typescript/wire-policy-ts.js";
import {
  chainSingleFieldNative,
  openapiLimitMeta,
  orderSingleFieldPatterns,
  type RefineDecimalMode,
  refineClauseFor,
  takeSingleFieldChain,
} from "../../../generator/zod-refine.js";
import { aggregateCanConflict } from "../../../ir/enrich/version-check.js";
import { createInputFields, wireCreateDefault } from "../../../ir/enrich/wire-projection.js";
import { isChangeAudited } from "../../../ir/plan/change-audit.js";
import { findLadder, ladderPredicates } from "../../../ir/plan/gate-ladder.js";
import {
  type HistoryActorHosts,
  historyActorTenant,
  resolvesHistoryActors,
} from "../../../ir/plan/history-actor.js";
import {
  hasSavePreconditions,
  QUERY_PARAM_MISMATCH_MESSAGES,
  type QueryParamMismatchKind,
  servesDerivedRoute,
} from "../../../ir/plan/index.js";
import { inputOnlyCreateParams } from "../../../ir/plan/input-only-create.js";
import { observerAppendTargets } from "../../../ir/plan/observers.js";
import { historyRouteStatuses } from "../../../ir/plan/read-route-status.js";
import { serverDefaultedFields } from "../../../ir/plan/server-default.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
} from "../../../ir/stdlib/generics.js";
import { unionInstanceName, variantTag } from "../../../ir/stdlib/unions.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedEntityPartIR,
  EnumIR,
  ExprIR,
  FindIR,
  InvariantIR,
  OperationIR,
  PayloadIR,
  RepositoryIR,
  TypeIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { findGateUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import {
  peelCollection,
  peelNullable,
  type WirePrimitive,
  wireTypeInfo,
} from "../../../ir/types/wire-types.js";
import { type ApiOperationIR, relativeOpPath } from "../../../ir/util/api-surface.js";
import { bytesType } from "../../../ir/util/bytes-type.js";
import { emitsRestCreate } from "../../../ir/util/canonical-lifecycle.js";
import { partsChildrenFirst } from "../../../ir/util/containment-parent.js";
import { existsReadAggregates } from "../../../ir/util/in-app-exists.js";
import type { ClassifyContext, SingleFieldPattern } from "../../../ir/util/invariant-classify.js";
import { isMergePatchUpdate, ruleMembers } from "../../../ir/util/merge-patch.js";
import { callerGates } from "../../../ir/util/op-gates.js";
import { opHasProvSite } from "../../../ir/util/prov-id.js";
import {
  collectReachableTypes,
  enumPool,
  findValueObjectInScope,
  orderValueObjectsByDependency,
  valueObjectPool,
} from "../../../ir/util/reachable-types.js";
import { responseWireFor } from "../../../ir/util/response-wire.js";
import { sortableFields } from "../../../ir/util/sortable-fields.js";
import { fieldFixedMessage, reasonPhrase } from "../../../ir/util/wire-policy.js";
import { walkExpr } from "../../../ir/validate/checks/shared.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { lowerFirst, upperFirst } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { blankTsLiterals, dropUnusedModuleDecls } from "../../../util/ts-scan.js";
import { errorLadderLines, raisesNotImplemented } from "./error-ladder.js";
import { voSchemaFields, wireSchemaRef } from "./wire-schema-decls.js";

// ---------------------------------------------------------------------------
// Hono routes file with OpenAPI annotations.
//
// Uses `@hono/zod-openapi`'s `OpenAPIHono` + `createRoute({...})` so every
// route is fully typed and self-describes via /openapi.json.  The response
// shape is the full wire DTO — root id + every field + nested DTOs for
// contained parts and value objects + derived values — so a frontend can
// render real data, not just the row's primary key.
//
// The wire shape is symmetric with the .NET path: same field set, same
// nesting, same casing.  The cross-check e2e test diffs the two specs to
// catch drift.
// ---------------------------------------------------------------------------

/** Marker line standing in for the `./problem-details` import until the router
 *  body is assembled — the named list depends on what the body references (see
 *  the patch at the bottom of `renderAggregateRoutes`). */

const PROBLEM_IMPORT_PLACEHOLDER = "/* __LOOM_PROBLEM_IMPORT__ */";

/** Marker line standing in for the `decimal.js` default import until the router
 *  body is assembled.
 *
 *  The header used to assert an invariant instead of checking one — "the route
 *  file itself never names `Decimal` directly, so a `moneySchema` import is
 *  sufficient" — and a `money` field with a LITERAL DEFAULT breaks it.  The
 *  default is rendered into the create-request zod schema through
 *  `wireDefaultLiteral` → `renderTsExpr`, which spells a money literal as a
 *  decimal.js construction:
 *
 *      weight: moneySchema.default(new Decimal("0.00")),   // TS2304
 *
 *  `money` is the flagship primitive and `= <literal>` the most ordinary
 *  modifier there is, so every such field in a model is one compile error (14
 *  in the 39-aggregate model this was found in).  Like the two placeholders
 *  either side of it, the line is decided from the ASSEMBLED BODY rather than
 *  from a predicate about what the body ought to contain — the only form of the
 *  claim that a new render site cannot falsify. */
const DECIMAL_IMPORT_PLACEHOLDER = "/* __LOOM_DECIMAL_IMPORT__ */";
const MONEY_SCHEMA_IMPORT_PLACEHOLDER = "/* __LOOM_MONEY_SCHEMA_IMPORT__ */";

/** Transaction wrapper for the audit / provenance history flush.  drizzle:
 *  `db.transaction`; mikroorm: the EntityManager's `db.transactional` (which
 *  opens a real DB transaction and threads its async context to the forked
 *  repo em — see the mikro repos' `keepTransactionContext` fork).  The callback
 *  var stays `tx` on both, so the repo construction + close line are shared.
 *  Also the transactional-workflow wrapper (`workflow-builder`). */
export function txWrapperCall(usingMikro: boolean): string {
  return usingMikro ? `db.transactional(async (tx) => {` : `db.transaction(async (tx) => {`;
}

// ── Response-boundary read masking (`mask unless`, authorization.md §5) ──
// A masked aggregate routes every RESPONSE serialization through
// `repo.toWireMasked(x, __maskUser)` instead of `repo.toWire(x)`, redacting
// masked fields the caller may not see.  `__maskUser` is a dedicated local
// (never collides with a gate-bound `currentUser`) resolved fail-closed:
// unauthenticated → null → redacted.  A mask-free aggregate keeps `toWire`
// verbatim, so non-mask projects stay byte-identical.

// ── Entity history — `GET /<agg>/{id}/history` (docs/audit.md) ──────────────

/** The per-entity history read.  Three things make it safe, in order:
 *
 *  1. **The gate.** `historyFind.requires` is the aggregate's own list-read
 *     gate, copied at enrichment — so history is never easier to reach than
 *     the entity read it replays.  Fails → 403, before any query runs.
 *
 *  2. **Entity reachability.** `audit_records` is a cross-context machinery
 *     table: it carries `target_type`/`target_id` and NO tenant column, so
 *     there is nothing on it for a capability query-filter to scope.  Scoping
 *     is therefore done on the ENTITY: the handler resolves the row through
 *     `repo.findById`, which already carries every capability predicate
 *     (`tenantOwned`'s tenant floor included) and honours the find's
 *     `ignoring` stance.  A row the caller cannot read yields 404 here — the
 *     same answer the entity read gives, so history discloses nothing about
 *     rows in another tenant, not even their existence.
 *
 *  3. **The mask.** The row → entry mapper drops each `mask unless` field's
 *     change entry for a caller who fails the predicate.
 *
 *  All three are needed: the gate alone leaks across tenants, reachability
 *  alone leaks masked fields to legitimate readers, and the mask alone leaves
 *  the endpoint open. */
/** The module-scope reader every history read calls — the derived route and a
 *  `queryHandler`'s `let h = Repo.history(id)` alike, so the trail has one
 *  implementation per aggregate.  It answers `null` when the row is absent or
 *  outside the caller's scope: the entity read resolves it, carrying every
 *  capability predicate (`tenantOwned`'s floor included) and the read's
 *  `ignoring` stance.  The read gate is the caller's, ahead of this call. */
function emitHistoryReader(
  ctx: EnrichedBoundedContextIR,
  agg: EnrichedAggregateIR,
  usingMikro: boolean,
  dbType: string,
  resolvesActors = false,
  /** The context's database, on a deployable with several: the reader takes
   *  its handle through `onDatabase` at entry. */
  database?: string,
): string[] {
  const masked = historyNeedsPrincipal(ctx.payloads, agg);
  const principal = masked
    ? `, currentUser: import("${authModule("user-types")}").User | null`
    : "";
  const mapped = `__rows.map((r) => ${historyMapperName(agg)}(${masked ? "r, currentUser" : "r"}))`;
  const tenant = historyActorTenant(agg);
  const recorded = recordsRow(agg, ctx);
  const answers = (entries: string): string[] =>
    recorded
      ? [
          `  const __entries = ${entries};`,
          `  return ${heldHistory(agg, { current: "__target", rows: "__rows", entries: "__entries" })};`,
        ]
      : [`  return ${entries};`];
  // The function returns a promise, so only a kept result is awaited.
  const now = recorded ? "await " : "";
  return [
    ...servedHistoryFunction(agg, ctx),
    `export async function ${historyReaderName(agg)}(${database === undefined ? "db" : "__given"}: ${dbType}, repo: ${agg.name}Repository, id: string${principal}): Promise<${recorded ? heldType("AuditEntry[]") : "AuditEntry[]"} | null> {`,
    ...(database === undefined ? [] : [`  const db = ${ownHandle(database, "__given")};`]),
    `  const __target = await repo.findById(${T.Ids}.${agg.name}Id(id));`,
    `  if (!__target) return null;`,
    ...historySelectStatement(ctx.name, agg, usingMikro, {
      schema: ref(tsNamespace(barrel("schema"), "schema")),
      and: ref(tsNamed("drizzle-orm", "and")),
      eq: ref(tsNamed("drizzle-orm", "eq")),
    }).map((l) => `  ${l}`),
    // The actors are resolved when the trail is read, against the tenant that
    // owns the viewed row: the name is never in the audit row.
    ...(resolvesActors && tenant
      ? answers(
          `${now}${T.resolveHistoryActors}(db, ${mapped}, ${
            tenant.kind === "self"
              ? "String(__target.id)"
              : `String(__target.${tenant.field} ?? "")`
          })`,
        )
      : answers(mapped)),
    `}`,
  ];
}

function emitHistoryRoute(
  payloads: readonly PayloadIR[],
  agg: EnrichedAggregateIR,
  find: FindIR,
  /** The context's `httpStatus` overrides.  This route's declared set is
   *  hand-rolled (the history find is `synthesized`, so `deriveContextOperations`
   *  skips it — see `apiSurfaceCoverage.notLifted`), so it resolves the
   *  `forbidden` / `not-found` rungs here: the runtime answer comes from the
   *  router's shared arms, which resolve the same map. */
  statuses: Record<string, number> | undefined,
  /** The aggregate's reads are recorded. */
  recorded: boolean,
): string[] {
  const out: string[] = [];
  const findGate = ladderPredicates(findLadder(find))[0];
  const aggSlug = routeSegmentFor(agg.name);
  out.push(`app.openapi(`);
  out.push(`  createRoute({`);
  out.push(`    method: "get",`);
  out.push(`    path: "/{id}/history",`);
  out.push(`    tags: ["${aggSlug}"],`);
  out.push(`    operationId: "${camelId(opFind(agg.name, "history"))}",`);
  out.push(`    request: { params: z.object({ id: ${T.UuidString} }) },`);
  out.push(`    responses: {`);
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: z.array(AuditEntryResponse) } } },`,
  );
  for (const status of historyRouteStatuses(find, { structuralErrorStatuses: statuses })) {
    out.push(
      `      ${status}: { description: ${JSON.stringify(reasonPhrase(status))}, content: { "application/problem+json": { schema: ${T.ProblemDetails} } } },`,
    );
  }
  out.push(`    },`);
  out.push(`  }),`);
  out.push(`  async (c) => {`);
  out.push(`    const { id } = c.req.valid("param");`);
  if (findGateUsesCurrentUser(find)) {
    out.push(
      `    const currentUser = (c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User }).get("currentUser");`,
    );
  }
  if (findGate) {
    // The history read is the derived find `history`, so its 403 `detail` is
    // the declared-find spelling `Forbidden: find <name>` — the same sentence
    // every backend answers for this refusal.
    out.push(
      `    if (!(${renderTsExpr(findGate)})) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: find ${find.name}`)});`,
    );
  }
  // Fail-closed principal for the mask pass: unauthenticated → null → every
  // masked field's change entry is dropped.  Bound only when there is a mask;
  // otherwise the mapper takes no principal (and the project need not carry an
  // `auth/user-types` module at all).
  if (historyNeedsPrincipal(payloads, agg)) {
    out.push(
      `    const __histUser = (c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser") ?? null;`,
    );
  }
  // (2) and (3) above — the shared reader resolves the row through the entity
  // read (the audit table has no tenant column to filter on) and maps the
  // trail through the mask.
  out.push(
    `    const __entries = await ${historyReaderName(agg)}(${historyReaderArgs(payloads, agg, "db", "repo", "id", "__histUser")});`,
  );
  // RS-27, same site class as the getById route above: history is a by-id read,
  // so its 404 carries the same sentence.
  out.push(`    if (!__entries) ${tsNotFoundThrow(agg.name, "id")}`);
  const entries = recorded
    ? recordedAnswer(answerHeld("__entries"), `${agg.name}.history`, "request")
    : "__entries";
  out.push(`    return c.json(${entries}, 200);`);
  out.push(`  },`);
  out.push(`);`);
  return out;
}

/** A derived operation's router-relative path in Hono's spelling — the
 *  collection root is `"/"`, params keep their `{id}` braces. */
export function honoPath(entry: ApiOperationIR): string {
  const rel = relativeOpPath(entry);
  return rel === "" ? "/" : rel;
}

export function buildRoutesFile(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: EnrichedBoundedContextIR,
  emitProvenance = false,
  // `persistence: mikroorm` — the audited / provenanced history flush runs on
  // the MikroORM EntityManager (`db.transactional` + `em.insert(<Row>, …)`)
  // instead of drizzle's `db.transaction` + `tx.insert(schema.<table>)`.  The
  // drizzle default keeps `usingMikro = false`, so its output is byte-identical.
  usingMikro = false,
  // What this deployable resolves a history actor against
  // (`src/ir/plan/history-actor.ts`); absent when it resolves none.
  historyActors?: HistoryActorHosts,
  /** The context's database, on a deployable keeping state in several
   *  (`ownHandle`): the router's handle is taken through `onDatabase`. */
  database?: string,
): string {
  // A provenanced write needs the same save+flush transaction: the
  // operation's `provenance_records` history rows must commit atomically
  // with the state change.  Detected by presence of a write-site (mirrors
  // emitProvenance), so an op that isn't provenanced keeps
  // the plain non-transactional handler.
  const provOps = emitProvenance
    ? agg.operations.filter((o) => o.visibility === "public" && opHasProvSite(o))
    : [];
  const fileHasProv = provOps.length > 0;
  // The co-located lineage surface (response DTO field + the shared
  // `ProvenanceLineage` schema) follows the field's existence, not whether
  // it is ever written — so a never-written provenanced field still emits
  // a (perpetually null) column and DTO key.
  // Only a root field can be provenanced (`loom.provenanced-part-field`).
  const fileHasProvField = emitProvenance && agg.fields.some((f) => f.provenanced);
  // A provenanced write pulls in the transactional handler + its db/events/
  // schema/randomUUID imports.
  const needsTx = fileHasProv;
  const existsReads = existsReadAggregates(agg);
  // Entity history (docs/audit.md): a change-audited aggregate's trail is the
  // built-in store's, written by its observers.  Driven by the
  // enrichment-derived `historyFind`, so the read surface can never disagree
  // with the gate/`ignoring` stance enrichment resolved.
  const historyFind = repo?.historyFind;
  // Lifecycle stamps (audit / softDelete) do NOT touch the route handler:
  // stamping happens persist-time in the drizzle save() (db/audit-stamp.ts),
  // reading the principal from the ambient request context.
  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  // Deferred: `decimal.js` joins the header only when the assembled body
  // actually names `Decimal` — which a money field's literal DEFAULT makes it
  // do (`.default(new Decimal("0.00"))`).  Patched from the body at the bottom
  // of this function, like the `./problem-details` and value-object imports.
  // Emitted first so the header keeps Biome's import order (a package
  // specifier sorts ahead of the relative `../lib/schemas` below it).
  lines.push(DECIMAL_IMPORT_PLACEHOLDER);
  // `moneySchema` is read off the assembled body too: a money value reaches a
  // route's schemas through any type the surface names (a payload or union
  // arm's value object), not only through the aggregate's own fields.
  lines.push(MONEY_SCHEMA_IMPORT_PLACEHOLDER);
  lines.push(`import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";`);
  // Deferred: `requireJsonContentType` joins the named imports only when this
  // router actually emits a body-carrying route (an aggregate with neither a
  // canonical create nor a public operation emits none, and an unused import
  // trips Biome's `noUnusedImports` on the emitted project).  Patched from the
  // assembled body at the bottom of this function, like the VO import.
  lines.push(PROBLEM_IMPORT_PLACEHOLDER);
  lines.push(`import { HTTPException } from "hono/http-exception";`);
  // Domain metrics (M-T7.1): per-operation + per-fault counters, recorded at
  // the same seams as the operation_invoked / fault log lines below.
  lines.push(`import { recordDomainFault, recordDomainOperation } from "${obsModule("metrics")}";`);
  lines.push(`import { ${agg.name} } from "${aggregateModule(agg.name)}";`);
  lines.push(
    // Provenanced routes instantiate the repo inside a
    // transaction (`new ${agg.name}Repository(tx, events)`), so the class
    // must be a value import there; otherwise it's only a parameter type.
    needsTx || existsReads.includes(agg.name)
      ? `import { ${agg.name}Repository } from "${repositoryModule(agg.name)}";`
      : `import type { ${agg.name}Repository } from "${repositoryModule(agg.name)}";`,
  );
  lines.push(tsImportSlot(barrel("ids")));
  // `ConcurrencyError` only when this aggregate is `versioned` OR event-sourced — a
  // non-versioned aggregate's route file stays byte-identical.  `NotImplementedError`
  // rides the same rule on `extern` operations: only their scaffold-once stub
  // raises it, and only this file's 501 arm catches it.
  const hasExternOp = raisesNotImplemented([agg]);
  const errorNames = [
    "DomainError",
    "AggregateNotFoundError",
    "DisallowedError",
    "ForbiddenError",
    "ExternHandlerError",
    ...(aggregateCanConflict(agg) ? ["ConcurrencyError"] : []),
    // The ladder answers a save precondition of an appended row too.
    ...([
      agg,
      ...observerAppendTargets(agg).flatMap((t) => ctx.aggregates.filter((a) => a.name === t)),
    ].some(hasSavePreconditions)
      ? ["SavePreconditionError"]
      : []),
    ...(hasExternOp ? ["NotImplementedError"] : []),
  ];
  lines.push(`import { ${errorNames.join(", ")} } from "${NODE_MODULES.errors}";`);
  // Domain-service namespaces the module's GATE expressions call.  A
  // `requires` gate is HOISTED out of the operation body to the caller
  // (`src/ir/util/op-gates.ts`), so it renders `Rules.fee(...)` INTO this file
  // while every other collector here only ever looked at operation bodies —
  // ledger row `F2-CB-C7`, a TS2304 in a project that generated clean.  The
  // gate set comes from `callerGates` rather than a local re-enumeration, so a
  // sixth gate site cannot reintroduce the hole; the `when` state gates and the
  // find read-gates render into the same file and join it.
  const gateExprs = [
    ...callerGates(agg).map((g) => g.expr),
    ...agg.operations.map((o) => o.when),
    ...(repo?.finds ?? []).map((f) => f.requires),
  ];
  const gateServices = domainServiceNamesInExprs(gateExprs);
  if (gateServices.length > 0) {
    lines.push(`import { ${gateServices.join(", ")} } from "${barrel("services")}";`);
  }
  // Every gate that renders into this file (`when` state gates, their
  // can-query companions, hoisted `requires` gates, find read-gates) may spell
  // an enum value like `OrderStatus.Shipped`; import those enums from
  // value-objects so the predicate type-checks (else TS2304).
  const whenEnums = new Set<string>();
  for (const gate of gateExprs) {
    walkExpr(gate, (e) => {
      if (e.kind === "ref" && e.refKind === "enum-value" && e.enumName) {
        whenEnums.add(e.enumName);
      }
    });
  }
  if (whenEnums.size > 0) {
    lines.push(`import { ${[...whenEnums].sort().join(", ")} } from "${barrel("value-objects")}";`);
  }
  // Extern operations (extern (b)) are now aggregate-owned hooks: the
  // route calls `aggregate.<op>(...)` like any other operation, so there is no
  // handler-registry import.
  if (needsTx) {
    // Provenanced operations write extra rows per successful
    // invocation, inside the same transaction as the aggregate save.
    // Needs the schema tables (runtime value), a UUID, and the db/events
    // types for the transactional repo (mirrors the workflow routes' imports).
    lines.push(`import { randomUUID } from "node:crypto";`);
    if (usingMikro) {
      // MikroORM edition: `db` is the EntityManager and the history rows are
      // its Row entities (`em.insert(<Row>, …)`), so pull the entity classes +
      // the EntityManager type in place of the drizzle schema module.
      const histRows = [...(fileHasProv || fileHasProvField ? [HISTORY_ROWS_OF.provenance] : [])];
      lines.push(`import { ${histRows.join(", ")} } from "${barrel("entities")}";`);
      lines.push(`import { requestContext } from "${obsModule("als")}";`);
      lines.push(
        `import { deferredDispatcher, type DomainEventDispatcher } from "${barrel("events")}";`,
      );
    } else {
      lines.push(`import * as schema from "${barrel("schema")}";`);
      lines.push(`import { requestContext } from "${obsModule("als")}";`);
      lines.push(
        `import { deferredDispatcher, type DomainEventDispatcher } from "${barrel("events")}";`,
      );
      lines.push(`import type { NodePgDatabase } from "drizzle-orm/node-postgres";`);
      // The history read filters `audit_records` by (target_type, target_id) —
      // the pair the write side indexes.  Only the read needs these operators;
      // the inserts above take a plain values object.
      if (historyFind) lines.push(`import { and, eq } from "drizzle-orm";`);
    }
  }
  if (historyFind) {
    lines.push(
      `import { type AuditEntry, type AuditFieldChange, type AuditHistoryRow, AuditEntryResponse, auditSnapshotValue, auditValueChanged } from "${NODE_MODULES.entityHistory}";`,
    );
  }

  // Schemas — value objects, enums, then per-DTO request / response
  // shapes.  Named via `.openapi("Foo")` so they appear in the spec's
  // `components.schemas` section (referenced rather than inlined).
  const usedVOs = collectUsedValueObjects(agg, repo, ctx);
  const usedEnums = collectUsedEnums(agg, repo, ctx);
  // Value objects are constructed inside route handlers
  // (`new Money(...)` from the validated body), so the runtime classes
  // must be in scope.  Enums travel as strings on the wire — no
  // import needed.
  // Defer the value-objects import line: emit a placeholder so the actual
  // names + per-symbol `type` qualifiers can be derived from the assembled
  // body below (a VO needs a runtime value only when the body constructs
  // it with `new <Vo>(`; otherwise inline `type` keeps the import green).
  const VO_IMPORT_PLACEHOLDER = "/* __LOOM_VO_IMPORT__ */";
  if (usedVOs.length > 0) lines.push(VO_IMPORT_PLACEHOLDER);
  lines.push("");

  for (const e of usedEnums) {
    const values = e.values.map((v) => `"${v}"`).join(", ");
    lines.push(`const ${e.name}Schema = z.enum([${values}]).openapi("${e.name}");`);
  }
  for (const vo of usedVOs) {
    lines.push(
      ...emitWireSchema(
        `const ${vo.name}Schema`,
        `${vo.name}`,
        voSchemaFields(vo),
        vo.invariants,
        new Set(voSchemaFields(vo).map((f) => f.name)),
        "exact",
      ),
    );
  }
  lines.push("");

  // Request schemas — Create, per-public-operation, per-find query.
  // The create schema + route are gated on `hasCreate`: an aggregate
  // that declares no create (explicit/`crud` → `canonicalCreate`) is
  // not constructible over HTTP and emits neither.  `forCreateInput`
  // excludes server-controlled fields (`managed`, `token`, `internal`)
  // from the client-supplied payload, keeping `immutable` (settable on
  // create) and `secret`.  Matches the .NET CreateRequest shape.
  // Event-sourced aggregates (appliers A2.2) are constructed from their
  // creation command: the POST body is the create action's params (not the
  // field set), and the factory emits-and-folds the creation event.  The
  // single `create` action drives the canonical POST route.
  const esCreate = agg.persistedAs === "eventLog" ? agg.creates?.[0] : undefined;
  // An event-sourced aggregate is constructible only via an emitting `create`
  // action (validator-enforced); without one it exposes no POST route (rather
  // than calling the suppressed field-based factory).
  const emitCreate = emitsRestCreate(agg);
  // Resolved ONCE per file: the request-component namespace is a per-document
  // property, so the collision set has to be decided over the whole context
  // rather than per call site.  Hoisted above the create block because the
  // canonical create request is one of the owners (F-026).
  const reqNameFor = requestComponentNamer(ctx);
  // Unified create-input shape: `{ name, type, optional, default }`.  ES
  // takes the create action's params (no defaults); state takes the
  // create-input field set (server-controlled fields excluded).
  const requiredFields: {
    name: string;
    type: import("../../../ir/types/loom-ir.js").TypeIR;
    optional: boolean;
    default?: import("../../../ir/types/loom-ir.js").ExprIR;
  }[] = esCreate
    ? esCreate.params.map((p) => ({ name: p.name, type: p.type, optional: false }))
    : [
        ...createInputFields(agg).map((f) => ({
          name: f.name,
          type: f.type,
          optional: !!f.optional,
          default: wireCreateDefault(f),
        })),
        // An input-only create param rides the request into the create body.
        ...inputOnlyCreateParams(agg).map((p) => ({
          name: p.name,
          type: p.type,
          optional: p.type.kind === "optional",
        })),
      ];
  // The create fields the door fills per request from a server-sourced default
  // (`now()` / `currentUser.*`): wire-optional, coalesced at the factory call.
  const serverDefaulted = new Map(
    serverDefaultedFields(requiredFields).map((f) => [f.name, f.default]),
  );
  if (emitCreate) {
    // Collision-aware: `Create<Agg>Request` is minted by its own rule, and a
    // workflow named `create<Agg>` spells the same string (F-026).
    const createReqName = reqNameFor({ kind: "create", aggregate: agg.name });
    lines.push(
      ...emitWireSchema(
        `export const ${createReqName}`,
        createReqName,
        requiredFields.map((f) => {
          // An explicit `= default` field is optional input: omitted → the
          // default is applied at the wire (`.default(...)`), so it drops
          // out of the request's required-set (mirrors the bool rule).  The
          // literal is passed to `emitWireSchema` separately so the
          // `.default(...)` lands AFTER any `.min`/`.max` chain (a
          // `ZodDefault` has no `.min`).
          const d = f.default;
          // A SERVER-SOURCED default (`now()` / `currentUser.*`) cannot be a
          // wire `.default(...)`: a Zod default literal is evaluated ONCE at
          // schema-build (module load), so `.default(new Date())` freezes every
          // omitted row to the server's boot time.  Instead the field is
          // wire-OPTIONAL and the create handler coalesces the per-request
          // value (`body.X ?? <now()/currentUser.*>`) — see the factory call.
          const serverSourced = serverDefaulted.has(f.name);
          // A non-nullable bool's `.default(false)` normally comes from
          // `zodFor` (the implicit bool rule).  When the field carries an
          // EXPLICIT default we drop that baked-in `.default(false)` and let
          // the declared literal drive the `.default(...)` below — otherwise a
          // `bool = true` would emit `z.boolean().default(false).default(true)`.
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
            default: d && !serverSourced ? wireDefaultLiteral(f.type, d) : undefined,
            optional: serverSourced || undefined,
          };
        }),
        agg.invariants,
        // Only fields present in the create input can be validated at the
        // wire boundary — an invariant over a field excluded from create
        // (e.g. a `managed` collection) is enforced in the domain layer,
        // not here.  Passing the create-input set drops those refines so
        // the schema never references an absent field.
        new Set(requiredFields.map((f) => f.name)),
        "exact",
      ),
    );
    lines.push(
      `const Create${agg.name}Response = z.object({ id: z.string() }).openapi("Create${agg.name}Response");`,
    );
    lines.push("");
  }

  for (const op of agg.operations.filter((o) => o.visibility === "public")) {
    // Collision-aware: two independent rules mint request-component names (this
    // one, and the workflow builder's `<Workflow>Request`), and `schedule` on
    // `WorkOrder` spells the same string as workflow `scheduleWorkOrder`.  The
    // shared minter owner-qualifies both halves when — and only when — they
    // genuinely collide (F-026).
    const reqName = reqNameFor({ kind: "operation", aggregate: agg.name, operation: op.name });
    const mergePatch = isMergePatchUpdate(op);
    lines.push(
      ...emitWireSchema(
        `export const ${reqName}`,
        reqName,
        // A merge-patch update (RS-47) takes every key as optional; `null`
        // stays legal only where the type is `T?`, whose `zodFor` is already
        // `.nullish()`.
        op.params.map((p) => ({
          name: p.name,
          base: zodFor(p.type),
          optional: mergePatch && p.type.kind !== "optional",
        })),
        // Field-level invariants (SYS-1): the update/mutating-op request DTO
        // gets the SAME wire constraints as create, not just the op's own
        // preconditions.  The `available = op.params` set below drops any
        // invariant over a field this op doesn't take (identical to the
        // create-input filtering above), so an invalid update is rejected at
        // the wire (422) instead of reaching the domain floor.
        [...agg.invariants, ...preconditionsAsInvariants(op)],
        new Set(op.params.map((p) => p.name)),
        "exact",
        mergePatch,
      ),
    );
  }
  lines.push("");

  if (repo) {
    for (const find of repo.finds) {
      // A synthesized find (paged-run queryHandler support) is never
      // auto-exposed by the aggregate router — the queryHandler's own route is
      // the exposure — so it emits no query schema / DTO / route here.
      if (find.synthesized) continue;
      // Only emit a Query schema when the find takes parameters or is paged —
      // a paged find adds `page` / `pageSize` query controls (P3b).  An empty
      // `<Find>Query = z.object({})` would be dead code otherwise.
      const paged = pagedReturn(find.returnType);
      if (find.params.length === 0 && !paged) continue;
      lines.push(`const ${upperFirst(find.name)}Query = z.object({`);
      for (const p of find.params) {
        lines.push(`  ${p.name}: ${requiredParam(zodFor(p.type, "query"), p.type)},`);
      }
      if (paged) {
        // Server-side pagination + sort controls (M-T2.6).  `sort` is a
        // DECLARED enum of the server-side whitelist — `sortableFields(agg)`,
        // the same list the repository builds its `sortColumns` map from — plus
        // the empty string the scaffold list's initial (unsorted) state sends.
        //
        // It used to be a bare `z.string()`, on the reasoning that "the
        // repository whitelists the column server-side (`sortColumns[sort] ??
        // id`), so an enum boundary is unnecessary".  Both halves of that were
        // wrong.  A bare index into an object literal reaches
        // `Object.prototype`, and `??` only guards null/undefined, so
        // `?sort=constructor` bound a Function as an ORDER BY parameter and
        // `?sort=__proto__` threw at query-build time — an uncaught 500 from a
        // spec-CONFORMANT query string.  (The repository now uses `Object.hasOwn`
        // as well; this enum is the outer, contract-level boundary — a typo'd
        // sort key is answered, not silently re-ordered by `id`.)  Publishing the
        // accepted keys also makes the OpenAPI contract honest: a fuzzer reads
        // the enum instead of guessing, and the client learns its typo.
        //
        // `page` and `pageSize` both carry a DECLARED upper bound
        // (`PAGED_MAX_PAGE` / `PAGED_MAX_PAGE_SIZE`).  With only `.min(1)` the published contract
        // permitted a `page × pageSize` product that overflows the SQL
        // `OFFSET` — a 500 the caller reached by obeying the spec
        // (schemathesis F4).  The bound is part of the contract, so the same
        // numbers are declared by all five backends.
        lines.push(
          `  page: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE}).default(${PAGED_DEFAULT_PAGE}),`,
          `  pageSize: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE_SIZE}).default(${PAGED_DEFAULT_PAGE_SIZE}),`,
          `  sort: z.enum([${[...sortableFields(agg), ""].map((f) => JSON.stringify(f)).join(", ")}]).default("id"),`,
          `  dir: z.string().default("asc"),`,
        );
      }
      lines.push(`}).openapi("${upperFirst(find.name)}Query");`);
    }
  }

  // Co-located provenance lineage schema, referenced (nullable) by every
  // provenanced field's `<field>_provenance` key.  A concrete object
  // schema rather than `z.unknown()` — the latter collapses zod-openapi's
  // response `_data` type to `never`.
  if (fileHasProvField) {
    lines.push(PROVENANCE_LINEAGE_DECL);
    lines.push("");
  }

  // Response DTOs — parts first (inner), value-object response variants
  // (already declared above as <Vo>Schema; re-used), then the aggregate
  // root.  Forward references aren't possible in zod, so the order
  // matters: parts referenced from the root must be declared first —
  // AND a nested part must precede the sibling that references it
  // (`Shipment.labels: z.array(LabelResponse)`), hence children-first.
  // Aggregate-level + part-level response schemas are exported so
  // the projection query routes can reuse them
  // verbatim without duplicating field-by-field declarations.
  for (const part of partsChildrenFirst(agg.parts)) {
    lines.push(...emitResponseDtoSchema(part, ctx));
  }
  lines.push(...emitResponseDtoSchema(agg, ctx));
  lines.push(
    `export const ${SCHEMA_NAMES.listResponse(agg.name)} = z.array(${agg.name}Response).openapi("${SCHEMA_NAMES.listResponse(agg.name)}");`,
  );
  // Paged response DTOs (P3b) — one per distinct `<carrier> paged` return on
  // this aggregate's repository finds.  `items` reuses the response-side zod
  // for the carrier (so an entity carrier maps to its `<Agg>Response`),
  // wrapped with the 1-based pagination envelope.
  {
    const pagedSeen = new Set<string>();
    for (const find of repo?.finds ?? []) {
      if (find.synthesized) continue;
      const paged = pagedReturn(find.returnType);
      if (!paged || pagedSeen.has(paged.name)) continue;
      pagedSeen.add(paged.name);
      lines.push(
        // The pagination counters are integers on every other backend's
        // OpenAPI (.NET/Java/Python/Phoenix emit `integer`), so mark them
        // `z.number().int()` here too — a bare `z.number()` emits `number` and
        // drifts the conformance-parity property-type check (M-T2.6).
        `export const ${paged.name} = z.object({ items: z.array(${zodForResponse(paged.arg, false)}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() }).openapi("${paged.name}");`,
      );
    }
  }
  // Discriminated-union response DTOs (P4b) — one `z.discriminatedUnion` per
  // distinct union find return; the tagged-wire shape mirrors the React
  // client's schema byte-for-byte (both derive from `unionMembers`).
  {
    const unionSeen = new Set<string>();
    // Tagged discriminated-union DTOs are emitted only for exception-less
    // operation returns (`operation foo(): X or NotFound`).  Union FINDS no
    // longer use one — a single-success find returns `<Agg>Response` directly
    // at 200 with the error/absent variant at its own status (exception-less.md
    // §4), so there is no tagged component to declare.
    const unionReturns = [
      ...agg.operations.flatMap((op) => (op.returnType ? [unionForFind(op.returnType, ctx)] : [])),
    ];
    const fieldZod = (f: UnionMemberField): string =>
      f.isId ? "z.string()" : zodForResponse(f.type, f.optional);
    for (const u of unionReturns) {
      if (!u || unionSeen.has(u.name)) continue;
      unionSeen.add(u.name);
      const members = unionMemberObjects(
        unionMembers(u.variants, ctx),
        fieldZod,
        zodForResponseInner,
      );
      lines.push(
        `export const ${u.name} = ${discriminatedUnionZod(members)}.openapi("${u.name}");`,
      );
    }
    // The OpenAPI split of each inline op-return union (M-FT.24): the 200 body
    // is the success arms only, and each error arm publishes its problem body.
    const problemSeen = new Set<string>();
    for (const op of agg.operations) {
      if (op.returnType?.kind !== "union") continue;
      const split = opUnionResponses(op.returnType.variants, ctx);
      if (split.errors.length === 0) continue;
      if (!unionSeen.has(split.successName)) {
        unionSeen.add(split.successName);
        const members = unionMemberObjects(split.success, fieldZod, zodForResponseInner);
        lines.push(
          `export const ${split.successName} = ${discriminatedUnionZod(members)}.openapi("${split.successName}");`,
        );
      }
      for (const arm of split.errors) {
        if (problemSeen.has(arm.problemName)) continue;
        problemSeen.add(arm.problemName);
        const body = arm.fields.map((f) => `${f.name}: ${fieldZod(f)}`).join(", ");
        lines.push(
          `export const ${arm.problemName} = ${T.ProblemDetails}.extend({ ${body} }).openapi("${arm.problemName}");`,
        );
      }
    }
  }
  // RFC 7807 ProblemDetails body — declared once for the project in
  // `http/problem-details.ts` (with the §3.2 `errors[]` extension for
  // validation failures, consumed by the frontend ACL's
  // `applyServerErrors`).  Imported above so OpenAPI route declarations
  // resolve the same Zod schema instance and the cross-backend wire
  // contract stays byte-identical.  See
  // https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/validation-error-extension.md.
  lines.push("");

  // The router.  Audited / provenanced aggregates also receive `db` +
  // `events` so the operation can run its save + audit insert + provenance
  // flush in one transaction.
  // The per-aggregate history mapper — module scope, beside the schemas, so the
  // route handler stays a few lines.  It is where `mask unless` composes into
  // the trail (see `renderHistoryEntryMapper`).
  if (historyFind) {
    lines.push(renderHistoryEntryMapper(ctx.payloads, agg));
    lines.push("");
  }

  // An in-app `exists` gate (no transaction of its own) reads the router's
  // `db` + `events` too; its types are imported from the references here.
  const dbType = needsTx
    ? usingMikro
      ? TT.EntityManager
      : `${TT.NodePgDatabase}<typeof schema>`
    : usingMikro
      ? TT.EntityManager
      : `${refType(tsNamed("drizzle-orm/node-postgres", "NodePgDatabase"))}<typeof ${refType(tsNamespace(barrel("schema"), "schema"))}>`;
  const eventsType = needsTx
    ? `${TT.DomainEventDispatcher}`
    : refType(tsNamed(barrel("events"), "DomainEventDispatcher"));
  if (historyFind) {
    lines.push(
      ...emitHistoryReader(
        ctx,
        agg,
        usingMikro,
        dbType,
        resolvesHistoryActors(historyActors, ctx, agg),
        database,
      ),
      "",
    );
  }
  // A change-audited aggregate's history read queries the built-in store, so
  // its router takes `db` as well (`routes.ts` mounts it with the same rule).
  const routerParams =
    needsTx || existsReads.length > 0 || isChangeAudited(agg)
      ? `repo: ${agg.name}Repository, db: ${dbType}, events: ${eventsType}`
      : `repo: ${agg.name}Repository`;
  const takesDb = routerParams.includes(", db: ");
  lines.push(
    `export function ${lowerFirst(agg.name)}Routes(${database !== undefined && takesDb ? routerParams.replace(", db: ", ", __given: ") : routerParams}): ${T.OpenAPIHono} {`,
  );
  if (database !== undefined && takesDb)
    lines.push(`  const db = ${ownHandle(database, "__given")};`);
  // `newApp()` from `./problem-details` constructs OpenAPIHono with the
  // shared validation `defaultHook` pre-wired — Zod parse failures emit
  // 422 ProblemDetails with `errors[]` for the frontend ACL.
  lines.push(`  const app = newApp();`);
  lines.push("");

  // Entity history — `GET /{id}/history` (docs/audit.md).  Two segments, so it
  // cannot be shadowed by the `/{id}` param route below the way a static
  // one-segment find can; registered here anyway to keep the reads together.
  // The reader above stays: a handler's `Repo.history(id)` calls it whether or
  // not the derived route is served.
  if (
    historyFind &&
    servesDerivedRoute(ctx, "get", `${API_BASE_PATH}/${routeSegmentFor(agg.name)}/{id}/history`)
  ) {
    lines.push(
      ...emitHistoryRoute(
        ctx.payloads,
        agg,
        historyFind,
        ctx.structuralErrorStatuses,
        recordsRow(agg, ctx),
      ).map((l) => `  ${l}`),
    );
    lines.push("");
  }

  // The ladder every domain router shares (`error-ladder.ts`): each fault answers,
  // logs and counts alike wherever it is raised.
  lines.push(
    ...errorLadderLines({
      aggregate: agg.name,
      // A save of `agg` also writes the rows its observers append, so it
      // raises what their writes raise (a unique key, a dangling reference).
      aggregates: [
        agg,
        ...observerAppendTargets(agg).flatMap((t) => ctx.aggregates.filter((a) => a.name === t)),
      ],
      contexts: [ctx],
      externBody: hasExternOp,
    }),
  );
  lines.push("");
  lines.push(`  return app;`);
  lines.push(`}`);
  // Patch the deferred `./problem-details` import (see the placeholder push
  // above) — `requireJsonContentType` only when a body-carrying handler calls
  // it.  Names stay in the pre-existing ASCII order Biome's import sorter
  // expects (`ProblemDetails` < `frameworkProblemBody` < `newApp` <
  // `requireJsonContentType`).
  const assembledSoFar = lines.join("\n");
  // Keyed on the symbol reference, never the spelled word: a router that
  // answers no problem body imports nothing a model type of that name would clash with.
  const problemNamed = [
    ...(refsTsSymbol(assembledSoFar, "ProblemDetails") ? ["ProblemDetails"] : []),
    "frameworkProblemBody",
    "newApp",
    "problemParams",
  ];
  // The shared guid wire schema, only when a route actually declares one:
  // keyed on its import symbol, never the spelled word, so a model type named
  // `UuidString` does not mint the library import beside its own.  ASCII
  // order puts it between the two `P`/`f` names above.
  if (refsTsSymbol(assembledSoFar, "UuidString")) problemNamed.splice(1, 0, "UuidString");
  if (/\bparseIfMatch\(/.test(assembledSoFar)) problemNamed.push("parseIfMatch");
  if (/\brequireJsonContentType\(/.test(assembledSoFar))
    problemNamed.push("requireJsonContentType");
  if (/\bversionETag\(/.test(assembledSoFar)) problemNamed.push("versionETag");
  if (/\bdomainFloorProblem\(/.test(assembledSoFar)) problemNamed.push("domainFloorProblem");
  // Patch the deferred `decimal.js` import.  Read off the assembled text with
  // string literals blanked, and keyed on the class's import symbol (any
  // position) rather than the spelled word, so neither a message naming the
  // word nor a model type `Decimal` mints the library import.
  const assembledScan = blankTsLiterals(assembledSoFar).replace(DECIMAL_IMPORT_PLACEHOLDER, "");
  // Replaced WITH its trailing newline so the unused case removes the line
  // outright rather than leaving a blank one in the header.
  const decimalImport = refsTsSymbol(assembledScan, "Decimal")
    ? `import Decimal from "decimal.js";\n`
    : "";
  const moneySchemaImport = /(?<![\w$.])moneySchema\b/.test(assembledScan)
    ? `import { moneySchema } from "${NODE_MODULES.libSchemas}";\n`
    : "";
  const assembled = lines
    .join("\n")
    .replace(`${MONEY_SCHEMA_IMPORT_PLACEHOLDER}\n`, moneySchemaImport)
    .replace(
      PROBLEM_IMPORT_PLACEHOLDER,
      `import { ${problemNamed.join(", ")} } from "${NODE_MODULES.problemDetails}";`,
    )
    .replace(`${DECIMAL_IMPORT_PLACEHOLDER}\n`, decimalImport);
  // Patch the deferred VO import: keep only names the body actually
  // references; tag each as `type` unless the body constructs it via
  // `new <Vo>(`.
  if (usedVOs.length > 0) {
    const usedNames = usedVOs.map((v) => v.name);
    // Strip string-literal contents before scanning so `.openapi("Quantity")`
    // doesn't count as a reference to the `Quantity` symbol.
    const rawAfterImport = assembled.slice(assembled.indexOf(VO_IMPORT_PLACEHOLDER));
    const bodyAfterImport = blankTsLiterals(rawAfterImport);
    const referenced = usedNames.filter((n) => new RegExp(`\\b${n}\\b`).test(bodyAfterImport));
    const isValue = (n: string): boolean => new RegExp(`new\\s+${n}\\(`).test(bodyAfterImport);
    const anyValue = referenced.some(isValue);
    // When every referenced VO is type-only, emit the whole-import form
    // `import type { … }` (Biome's useImportType prefers it over inline
    // `type` qualifiers when all named imports are type-only).
    let replacement = "";
    if (referenced.length > 0 && !anyValue) {
      replacement = `import type { ${referenced.join(", ")} } from "${barrel("value-objects")}";`;
    } else if (referenced.length > 0) {
      const symbols = referenced.map((n) => (isValue(n) ? n : `type ${n}`));
      replacement = `import { ${symbols.join(", ")} } from "${barrel("value-objects")}";`;
    }
    return pruneUnusedRouterDecls(assembled.replace(VO_IMPORT_PLACEHOLDER, replacement) + "\n");
  }
  return pruneUnusedRouterDecls(assembled + "\n");
}

/** A router whose routes the api's scaffolded handlers serve keeps only what it
 *  still reads: the schemas and imports no route names are dropped, and the
 *  repository parameter a route-less router never touches is underscored. */
function pruneUnusedRouterDecls(src: string): string {
  const pruned = dropUnusedModuleDecls(src);
  const sig = /^export function \w+Routes\(repo: /m.exec(pruned);
  if (!sig) return pruned;
  const rest = blankTsLiterals(pruned.replace("(repo: ", "(_: "));
  return /(?<![\w$.])repo\b/.test(rest) ? pruned : pruned.replace(/(Routes\()repo: /, "$1_repo: ");
}

/** The PROVENANCED write path of an operation route, emitted once and
 *  shared by the void-204 handler and the returning (`X or NotFound`) one.
 *
 *  Load, mutate, save, then flush the provenance history in ONE transaction (built on `db`, mirroring the workflow routes) so
 *  the state change and its derived records commit or roll back atomically —
 *  D-WRITE-TX's "state + provenance in one tx; dispatch after commit".
 *
 *  `capture: true` makes the transaction RETURN the operation's tagged result
 *  (`db.transaction` / `em.transactional` both resolve to their callback's
 *  value), binding it to `result` outside the transaction so the caller can
 *  translate an error variant to ProblemDetails AFTER the commit.  That is the

/** A find whose return type is a discriminated union — inline `A or B` or a
 *  reference to a named `payload Foo = …`.  Returns the DTO name + variants. */
function unionForFind(
  t: TypeIR,
  ctx: BoundedContextIR,
): { name: string; variants: TypeIR[] } | null {
  if (t.kind === "union") return { name: unionInstanceName(t.variants), variants: t.variants };
  if (t.kind === "entity") {
    const p = ctx.payloads.find((pl) => pl.name === t.name && pl.variants);
    if (p?.variants) return { name: p.name, variants: p.variants };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Response DTO schema emission — the declared response record's rows.
// ---------------------------------------------------------------------------

export function emitResponseDtoSchema(
  ent: EnrichedAggregateIR | EnrichedEntityPartIR,
  ctx: BoundedContextIR,
): string[] {
  const lines: string[] = [];
  const name = `${ent.name}Response`;
  lines.push(`export const ${name} = z.object({`);
  // The rows of the declared response record (`responseWireFor`) — the read
  // contract every backend's response DTO and the `toWire` serializer render,
  // so the schema, the OpenAPI spec and the wire agree by construction.
  for (const wf of responseWireFor(ctx.payloads, ent)) {
    if (wf.source === "id") {
      lines.push(`  ${wf.name}: z.string(),`);
    } else {
      // A `mask unless` field is redacted to `null` for callers who fail the
      // predicate (see `toWireMasked`), so its response schema admits null —
      // as `.nullish()`, the spelling every other nullable response field
      // takes, so the OpenAPI required set agrees with the other backends
      // (a nullable property is not required on any of them).
      const z = zodForResponse(wf.type, wf.optional);
      const masked = wf.maskUnless !== undefined && !isNullishZod(z) ? nullishZod(z) : z;
      lines.push(`  ${wf.name}: ${masked},`);
    }
  }
  // (M-T6.12) No trailing `<field>_provenance` sibling any more: the lineage
  // rides inside the provenanced field's own key as the `Provenanced<T>`
  // carrier, emitted by `zodForResponse`'s `provenanced` arm.
  lines.push(`}).openapi("${name}");`);
  return lines;
}

// ---------------------------------------------------------------------------
// zod helpers
//
// THREE primitive-to-Zod tables, split by where the value comes from:
//
//   * `QUERY_PRIMITIVE` — a query-string value is ALWAYS a string, so the
//     coercion is the parse: `?qty=3` has to become the number 3.
//   * `BODY_PRIMITIVE` — a JSON body carries REAL types, so there is nothing
//     to coerce and coercing is actively wrong: `z.coerce.number()` is
//     `Number(input)`, which accepts `false` (→ 0) and `"12"` (→ 12) for a
//     field the spec declares `{"type":"number"}`, and `z.coerce.date()`
//     accepts `false` (→ the epoch) for `{"type":"string","format":"date-time"}`.
//     The server then honours its declared BOUNDS while ignoring its declared
//     TYPE (schemathesis F7).  Coercion also leaks into the published spec:
//     zod-to-openapi marks every coerced field `nullable: true`, because a
//     coercing schema does accept `null`.
//   * `RESPONSE_PRIMITIVE` — the strict equivalents; the server serialises
//     into the declared shape.
//
// Money crosses as `moneySchema` on the request side (a parse chain producing
// a decimal.js Decimal) and as `z.string()` on the response side (Decimal's
// canonical JSON form).  Datetime: an ISO-8601 string in BOTH directions —
// inbound it is `.transform`ed to the `Date` the domain layer expects, so the
// handler code is unchanged from the `z.coerce.date()` era.
// ---------------------------------------------------------------------------

/** An ISO-8601 datetime STRING parsed into a `Date`.  Published as
 *  `{"type":"string","format":"date-time"}` — the same declaration
 *  `z.coerce.date()` produced, minus its spurious `nullable: true` — while
 *  rejecting the booleans/numbers the coercion accepted.  It also fixes the
 *  coercion artefact message (`"Invalid input: expected date, received Date"`,
 *  which reached users through the validation catalog); this reads
 *  `"Invalid ISO datetime"`.
 *
 *  BOTH flags are load-bearing, and each names a real caller: `offset` keeps
 *  `+02:00` forms legal, and `local` keeps the UNQUALIFIED form legal because
 *  that is what the generated FRONTENDS send — a datetime field renders as a
 *  native `<input type="datetime-local">`, whose value is `2024-01-01T00:00`
 *  (no seconds, no zone) and crosses the wire as that plain string (see
 *  `_frontend/form-helpers.ts`).  Dropping `local` would 422 every datetime
 *  form submission in the emitted UI. */
const BODY_DATETIME =
  "z.string().datetime({ offset: true, local: true }).transform((s: string) => new Date(s))";

/** An ISO-8601 calendar DATE (`2026-01-01`) — no time, no offset.  It stays the
 *  string it arrived as (the domain holds the same text), so no client zone can
 *  move it.  `.date()` refuses a non-date (`2026-02-30`, `2026-01-01T00:00Z`) as
 *  the typed 422 rather than letting Postgres answer 500, and publishes
 *  `format: date`.  The same schema serves a body, query and path value. */
const BODY_DATE = "z.string().date()";

/** A query-string / path-segment `bool`, parsed from its four legal textual
 *  spellings.
 *
 *  `z.coerce.boolean()` is `Boolean(input)`, and a query value is ALWAYS a
 *  string — so `?f=false`, `?f=0` and `?f=` all bound `true` (only the absent
 *  key differed), and the find answered with exactly the rows the caller asked
 *  to exclude, at 200.  .NET, FastAPI and Spring all parse `"false"` as false,
 *  so it was a cross-backend wire divergence as well as a wrong answer.  #2566
 *  fixed this class for BODIES (`BODY_PRIMITIVE`, uncoerced); this is the
 *  query/path half of the same rule.
 *
 *  `preprocess` rather than `z.enum([...]).transform(...)` because the
 *  published declaration has to stay `{"type":"boolean"}` — the cross-backend
 *  spec diff compares it against four other backends that declare a boolean
 *  query param as a boolean.  Verified on both zod majors: zod 3 +
 *  `@hono/zod-openapi@0.19` and zod 4 + `@hono/zod-openapi@1` each publish
 *  `{"type":"boolean"}` for this chain, and `v` infers as `unknown` from
 *  `preprocess`'s own signature under `--strict` on both (and the coercion's spurious
 *  `nullable: true` goes away with it, exactly as it did for `BODY_DATETIME`).
 *  An unrecognised spelling falls through to `z.boolean()`, i.e. a typed 422. */
export const QUERY_BOOL = `z.preprocess((v) => (v === "true" || v === "1" ? true : v === "false" || v === "0" ? false : v), z.boolean({ error: ${JSON.stringify(QUERY_PARAM_MISMATCH_MESSAGES.bool)} }))`;

/** A declared `int` is an `int4` COLUMN, so its wire form carries that bound and
 *  publishes `format: int32` — what .NET and java have always emitted.
 *
 *  node published `{"type": "integer"}` with no bound and enforced none, so a
 *  value the contract permitted — measured, `qty: 9543751572142` — reached the
 *  column and answered **500** (schemathesis F11). `.min`/`.max` make the
 *  rejection the shared 422 `defaultHook` answers, and `.openapi({format})`
 *  makes the published shape match the two backends that were already right.
 *
 *  `long` carries the SAFE-INTEGER bound instead of an int64 one (M-T5.23 /
 *  `D-LONG-AVG-DEFAULTS`).  The earlier reading — "a bound nothing enforces is
 *  worse than none" — was right about int64 and wrong about the alternative:
 *  this backend stores `long` as a JS `number`
 *  (`bigint(col, { mode: "number" })`), so ±(2^53−1) is not an arbitrary
 *  narrowing, it is the exact range the backend can hold, and it IS enforceable
 *  because the value is already a JS number by the time zod sees it.  The
 *  ruling declared that ceiling rather than upgrade the representation.
 *
 *  MEASURED 2026-09-13 against the real deserializers, which is what decided
 *  the shape: zod 4's own `.int()` already refuses anything outside
 *  ±(2^53−1) (`Too big: expected int to be <=9007199254740991`), so the v5
 *  package enforced the ceiling by accident of its zod major — while v4 (zod
 *  `^3.25`, whose `.int()` is `Number.isInteger`) accepted `1e19` and wrote it
 *  into a bigint column.  `LONG_SAFE` makes the contract explicit on both, and
 *  as a `.refine` rather than `.min`/`.max` it is deliberately ENFORCED WITHOUT
 *  BEING PUBLISHED — the same call `NO_NUL` makes below: java/.NET/elixir carry
 *  int64 exactly and publish `format: int64`, and a node-only bound in the
 *  OpenAPI would make the SAME `.ddd` publish two different contracts. */
/** The int4 range an `int` column has, as a zod chain fragment. Split out from
 *  the published format so a field that declares its OWN, tighter bound can
 *  drop the range and keep the format (see `INT32_RANGE` use below). */
/** A declared `string` lands in a Postgres `text` column, which cannot hold
 *  U+0000: the driver rejects the row with `CharacterNotInRepertoireError`
 *  (22021) and the error escapes as a **500** on every backend (schemathesis
 *  F20). NUL is a legal JSON string character, so nothing upstream refuses it.
 *
 *  A `.refine` rather than a `.regex`: a refine is invisible to the OpenAPI
 *  emitter, and this is deliberately ENFORCED WITHOUT BEING PUBLISHED. Putting
 *  `pattern: "^[^\u0000]*$"` on every string in every schema would be a large,
 *  noisy contract change for a character no real client sends — and the server
 *  being stricter than its contract is safe, where the reverse (F21) is not.
 *
 *  Only plain `string` needs it: `guid`, `datetime` and `money` cross as
 *  strings too, but each already has a parse or pattern a NUL cannot pass. */
const NO_NUL = '.refine((s: string) => !s.includes("\\u0000"))';

/** The base a plain `string` field starts from — the marker for "this field is
 *  a bare string and wants the NUL guard".  `guid`/`datetime`/`money` cross as
 *  strings too but each carries a parse or pattern a NUL cannot pass, so they
 *  are deliberately not matched here. */
const PLAIN_STRING_BASE = "z.string()";

/** The bound carries the cross-backend range sentence (RS-42) rather than
 *  zod's own text, which is both framework-worded and zod-major-specific
 *  ("Too big: expected number to be <=…" on 4, "Number must be less than or
 *  equal to …" on 3). */
const INT32_BOUND = tsIntegerRange("int");
const LONG_BOUND = tsIntegerRange("long");
const INT32_MIN_CALL = `.min(${INT32_BOUND.min}, ${JSON.stringify(fieldFixedMessage("integer-range"))})`;
const INT32_MAX_CALL = `.max(${INT32_BOUND.max}, ${JSON.stringify(fieldFixedMessage("integer-range"))})`;
const INT32_RANGE = `${INT32_MIN_CALL}${INT32_MAX_CALL}`;
/** `long`'s enforced-but-unpublished safe-integer bound — see the block comment
 *  above.  A `.refine` is invisible to the OpenAPI emitter, so the published
 *  shape stays the plain integer every other backend publishes while this
 *  backend refuses the values it cannot carry exactly. */
const LONG_SAFE = `.refine((n: number) => n >= ${LONG_BOUND.min} && n <= ${LONG_BOUND.max})`;
/** The published `format`, WITHOUT the bound.  This is the whole RESPONSE
 *  half: a response value came out of the very `int4` column the bound
 *  describes, so validating it again buys nothing — but the published shape
 *  still has to match .NET's and java's, which carry `format: int32` in both
 *  directions. */
const INT32_FORMAT = '.openapi({ format: "int32" })';
const INT32 = `${INT32_RANGE}${INT32_FORMAT}`;

/** zod's `{ error }` for a query/path value that does not parse as `kind` —
 *  the ruled `type-mismatch` sentence (`QUERY_PARAM_MISMATCH_MESSAGES`), which
 *  `defaultHook` answers as `field.type-mismatch`. */
const queryMismatch = (kind: QueryParamMismatchKind): string =>
  `{ error: ${JSON.stringify(QUERY_PARAM_MISMATCH_MESSAGES[kind])} }`;

/** A query-string / path-segment `date`: `BODY_DATE`'s parse, refused with the
 *  query mismatch sentence. */
const QUERY_DATE = `z.string().date(${queryMismatch("date")})`;

/** A required `json` value.  `z.unknown()` alone accepts `undefined`, so a
 *  request that omits the field would pass, and the served document would call
 *  it optional.  An optional one adds `.nullish()` back. */
const REQUIRED_JSON = "z.unknown().nonoptional()";

/** A number read off a query or path value.  `Number("")` is `0`, so an empty
 *  value is turned into one that does not parse and refused as the mismatch it
 *  is.  Query schemas take no chained refinements; bodies, which do, never
 *  coerce. */
const blankIsNoNumber = (parse: string): string =>
  `z.preprocess((v) => (v === "" ? Number.NaN : v), ${parse})`;

const QUERY_PRIMITIVE: Record<WirePrimitive, string> = {
  int: blankIsNoNumber(
    `z.coerce.number(${queryMismatch("integer")}).int(${queryMismatch("integer")})${INT32}`,
  ),
  long: blankIsNoNumber(
    `z.coerce.number(${queryMismatch("integer")}).int(${queryMismatch("integer")})${LONG_SAFE}`,
  ),
  decimal: blankIsNoNumber(`z.coerce.number(${queryMismatch("decimal")})`),
  money: T.moneySchema,
  // A query string is the same Postgres `text` a body string is, so it gets
  // the same NUL guard — without it a `%00` reached the driver as a 500.
  string: `z.string()${NO_NUL}`,
  bool: QUERY_BOOL,
  datetime: `z.coerce.date(${queryMismatch("datetime")})`,
  date: QUERY_DATE,
  // A `guid` lands in a `uuid` column: a value that is none is a 422 here, not
  // a driver error.
  guid: T.UuidString,
  json: REQUIRED_JSON,
  File: FILE_REF_ZOD,
  // A request never carries the history entry record (`loom.audit-entry-position`).
  AuditEntry: "z.never()",
};

export const BODY_PRIMITIVE: Record<WirePrimitive, string> = {
  int: `z.number().int()${INT32}`,
  long: `z.number().int()${LONG_SAFE}`,
  decimal: "z.number()",
  money: T.moneySchema,
  string: "z.string()",
  bool: "z.boolean()",
  datetime: BODY_DATETIME,
  date: BODY_DATE,
  guid: T.UuidString,
  json: REQUIRED_JSON,
  File: FILE_REF_ZOD,
  // A request never carries the history entry record (`loom.audit-entry-position`).
  AuditEntry: "z.never()",
};

const RESPONSE_PRIMITIVE: Record<WirePrimitive, string> = {
  int: `z.number().int()${INT32_FORMAT}`,
  long: "z.number().int()",
  decimal: "z.number()",
  money: "z.string()",
  string: "z.string()",
  bool: "z.boolean()",
  datetime: "z.string()",
  date: "z.string()",
  guid: "z.string()",
  json: REQUIRED_JSON,
  File: FILE_REF_ZOD,
  // The entry schema the history route serves (`audit/history.ts`).
  AuditEntry: T.AuditEntryResponse,
};

/** What the served document calls a parameter whose schema coerces or
 *  preprocesses its text: such a schema accepts `undefined`, so the generator
 *  publishes it as optional and nullable unless told otherwise. */
const COERCED_PARAM_TYPE: Partial<Record<string, string>> = {
  int: 'type: "integer"',
  long: 'type: "integer"',
  decimal: 'type: "number"',
  bool: 'type: "boolean"',
  datetime: 'type: "string", format: "date-time"',
};

/** `z`, the parse of a path or query parameter of type `t`, published as the
 *  required, non-null parameter a non-optional `t` is.  Only the document
 *  changes: what the schema accepts stays. */
export function requiredParam(z: string, t: TypeIR): string {
  const published = t.kind === "primitive" ? COERCED_PARAM_TYPE[t.name] : undefined;
  return published ? `${z}.openapi({ ${published}, param: { required: true } })` : z;
}

export function zodFor(t: TypeIR, context: "create-body" | "body" | "query" = "body"): string {
  // A `bytes(max: N)` in a JSON body is base64; over its maximum it is a
  // field rejection (422).  A raw body bound to one is read by `readRawBody`.
  const bytes = bytesType(t);
  if (bytes) {
    const z = `z.base64().refine((s) => Buffer.from(s, "base64").byteLength <= ${bytes.max}, { message: "Must be at most ${bytes.max} bytes" }).openapi({ format: "byte" })`;
    return bytes.optional ? `${z}.nullish()` : z;
  }
  const info = wireTypeInfo(t, "request");
  if (info.isNullable) {
    // A NULLABLE collection keeps "omitted → null", so the create-body
    // collection default below must not fire inside it: `legs: Leg[]?` has to
    // stay able to distinguish "not supplied" from "supplied empty".  Only the
    // collection default is suppressed — the nullable-bool path is unchanged.
    const inner = peelNullable(t);
    const innerContext =
      context === "create-body" && wireTypeInfo(inner, "request").isCollection ? "body" : context;
    return nullishZod(zodFor(inner, innerContext));
  }
  if (info.isCollection) {
    const arr = `z.array(${zodFor(peelCollection(t), context)})`;
    // A non-nullable collection in a CREATE body defaults to the empty array
    // when omitted — the wire half of `hasImplicitDefault`'s `array` arm
    // (audit #2864 G4).  Without it Hono alone marks the collection required
    // while the other four backends derive their required-set straight from
    // `isRequiredCreateInput` and have already dropped it, which shows up as
    // `required-only-honoApi=[<field>]` in the 5-way parity diff.
    //
    // Scoped to `create-body` for the same reason the bool arm below is: a
    // command body requires every non-nullable parameter, so an absent
    // collection there is a missing required field, not an empty one (RS-26).
    // The merge-patch `update` makes the key optional instead, and an absent
    // one keeps the stored value (RS-47).
    return context === "create-body" ? `${arr}.default([])` : arr;
  }
  switch (info.refKind) {
    case "primitive":
      // A non-nullable bool in a CREATE body defaults to `false` when omitted —
      // matching .NET model-binding and Phoenix, which both treat an absent
      // create bool as false and drop it from `required`.  Without this Hono
      // alone marks the bool required, tripping the cross-backend parity
      // required-set (`required-only-honoApi=[<bool>]`).
      //
      // Scoped to `create-body` deliberately.  The rule is a CREATE-INPUT rule
      // — `hasImplicitDefault` in `wire-projection.ts` defines it as "an
      // omitted create input is well-defined without an explicit `= default`"
      // — and applying it to every request body silently corrupted the others:
      // an operation (`update` included) whose bool param the client omits had
      // it set to FALSE rather than rejected, so a PUT that left out
      // `active: bool = true` flipped a stored `true` to `false`, using a value
      // that is not even the declared default.  That is the proto3 lesson
      // (a wire-level default makes "absent" indistinguishable from "the
      // default value", which breaks partial and full-replacement updates
      // alike).  An operation parameter has no default to fall back on, so an
      // omitted one is a client error, not a `false`.
      //
      // Query params carry a textual bool, parsed by `QUERY_BOOL` — the four
      // legal spellings, never `Boolean(input)` (see that constant).
      //
      // A body bool must NOT be coerced.  `z.coerce.boolean()` is
      // `Boolean(input)`, and `Boolean(undefined) === false` — so a coerced
      // bool ACCEPTS an absent key and yields `false`.  That is the same
      // silent wire-default the paragraph above rejects, just spelled
      // implicitly: dropping the `.default(false)` from the update slot did
      // nothing while the coercion stayed, because the coercion IS the
      // default.  It is also why the field vanished from the served spec's
      // `required` — zod-to-openapi derives requiredness from
      // `schema.isOptional()`, i.e. "does it accept `undefined`", and a
      // coerced bool does (`required-only-dotnet=[onCall]` in the 5-way
      // parity diff).  JSON carries real booleans, so there is nothing to
      // coerce in a body anyway — which is the argument `BODY_PRIMITIVE` now
      // generalises to every other primitive (F7); this arm survives only for
      // the create-body `.default(false)` half.
      if (info.primitive === "bool" && context === "create-body") {
        return "z.boolean().default(false)";
      }
      return context === "query"
        ? QUERY_PRIMITIVE[info.primitive!]
        : BODY_PRIMITIVE[info.primitive!];
    case "id":
      // A REFERENCE (`Customer id`) is a uuid on the wire and a `UUID` column
      // in Postgres, so the wire validator says so: a bare `z.string()` let a
      // non-uuid through to the driver, whose `invalid input syntax for type
      // uuid` escaped as a 500 — while the SAME id in a PATH parameter was
      // already uuid-validated, so the backend disagreed with itself
      // (schemathesis F2/F3).  `UuidString` answers the standard 422 instead
      // and publishes `format: uuid` through zod-openapi, matching .NET's
      // `Guid`, Java's `UUID` and Phoenix's `format: :uuid`.
      //
      // Both halves of that self-consistency argument move together, which is
      // why this arm shares `UuidString` with the path param rather than
      // keeping its own spelling: loosening one and not the other would
      // recreate the disagreement in the opposite direction.
      //
      // `context` is deliberately ignored: the same rule holds for a body
      // field and for a `?owner=` query parameter (F3 is F2 through the query
      // string), and both funnel through this one arm.
      return T.UuidString;
    case "enum":
    case "valueObject":
      return wireSchemaRef(info.base);
    case "entity":
      return "z.unknown()";
    case "provenanced":
      // Unreachable: the `Provenanced<T>` carrier rides the RESPONSE wire shape
      // only — a create/update body carries the bare value the caller supplies.
      throw new Error(PROVENANCED_REQUEST_ERROR);
  }
}

/** Response-side zod for a `TypeIR`.  Decimals are exposed as strings on
 *  the wire (JSON loses precision); datetimes as ISO strings; ids as
 *  plain strings.  Every other shape mirrors the request side. */
export function zodForResponse(t: TypeIR, optional: boolean): string {
  const z = zodForResponseInner(t);
  // `zodForResponseInner` already appends `.nullish()` for a nullable type;
  // only add it for an `optional` field whose type isn't already nullable,
  // so an optional `T?` field doesn't emit `.nullish().nullish()`.
  const alreadyNullable = wireTypeInfo(t, "response").isNullable;
  return optional && !alreadyNullable ? nullishZod(z) : z;
}

export function zodForResponseInner(t: TypeIR): string {
  const info = wireTypeInfo(t, "response");
  if (info.isNullable) return nullishZod(zodForResponseInner(peelNullable(t)));
  if (info.isCollection) return `z.array(${zodForResponseInner(peelCollection(t))})`;
  switch (info.refKind) {
    case "primitive":
      return RESPONSE_PRIMITIVE[info.primitive!];
    case "id":
      return "z.string()";
    case "enum":
    case "valueObject":
      return wireSchemaRef(info.base);
    case "entity":
      return `${info.base}Response`;
    case "provenanced":
      // `{ value, lineage }` — the value's own response zod plus the shared
      // nullable `ProvenanceLineage` object, keyed off the carrier's member
      // list so this route schema and every other target name the same two keys.
      return `z.object({ ${provenancedEntries(
        zodForResponseInner(info.carried!),
        "ProvenanceLineage.nullable()",
      )
        .map(([k, v]) => `${k}: ${v}`)
        .join(", ")} })`;
  }
}

/** Render a create-input field's default in WIRE form for its zod schema.
 *  An enum field's request schema is `z.enum([<wire strings>])`, so its
 *  `.default(...)` must be the wire STRING — not the runtime enum const
 *  `Enum.Value` that `renderTsExpr` emits for an enum-value expression.
 *  The route file imports the value-object runtime classes but NOT the
 *  enum consts (enums travel as strings on the wire), so a const
 *  reference is undefined at bundle time ("SalesOrderStatus is not
 *  defined").  Emitting the value name as a string literal is both
 *  in-scope and wire-correct.  Every non-enum default renders as its
 *  ordinary TS expression. */
export function wireDefaultLiteral(type: TypeIR, d: ExprIR): string {
  const inner = peelNullable(peelCollection(type));
  if (inner.kind === "enum" && d.kind === "ref" && d.refKind === "enum-value") {
    return JSON.stringify(d.name);
  }
  // A VALUE-OBJECT default: `.default(...)` feeds a zod schema whose output is
  // the WIRE object, so the literal must be that object — not the domain class
  // `renderTsExpr` would produce.  This one COMPILES either way, because TS is
  // structural and the emitted class happens to carry matching public fields,
  // which is exactly why it went unnoticed while python (`mypy --strict`) and
  // .NET (CS0246) could not build the same source at all.  A value object whose
  // class shape diverges from its wire shape — a private field, a getter, a
  // renamed property — would break here silently.
  if (d.kind === "call" && d.callKind === "value-object-ctor") {
    const entries = d.args
      .map((a, i) => {
        const slot = d.argNames?.[i];
        return slot ? `${slot}: ${renderTsExpr(a)}` : renderTsExpr(a);
      })
      .join(", ");
    return `{ ${entries} }`;
  }
  return renderTsExpr(d);
}

export function collectUsedValueObjects(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  ctx: BoundedContextIR,
): ValueObjectIR[] {
  const pool = valueObjectPool(ctx);
  const { valueObjects } = collectReachableTypes(aggSchemaSeeds(agg, repo, ctx), pool);
  // Dependency order, not pool order: each VO becomes a `const <Vo>Schema` in
  // one module, and the pool lists context-local VOs before the root-level
  // (shared-kernel) ones folded in at enrichment.  A local VO that wraps a
  // root VO must come after it, or its initialiser reads the root schema in
  // its temporal dead zone (TS2448/TS2454) and the module throws on load.
  return orderValueObjectsByDependency(pool.filter((v) => valueObjects.has(v.name)));
}

export function collectUsedEnums(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  ctx: BoundedContextIR,
): EnumIR[] {
  const { enums } = collectReachableTypes(aggSchemaSeeds(agg, repo, ctx), valueObjectPool(ctx));
  // `enumPool`, not `ctx.enums`: an enum declared in a SIBLING context is a
  // legal field type, and this list is what MINTS the route file's
  // `const <E>Schema = z.enum([...])`.  Filtering `ctx.enums` dropped the
  // declaration while the request/response schemas below still referenced the
  // name — `ReferenceError: <E>Schema is not defined` at module load, so the
  // api process exited on boot.
  return enumPool(ctx).filter((e) => enums.has(e.name));
}

/** Every type named on the aggregate's HTTP surface — its own fields,
 *  derived, public-operation + find params, and contained parts.  The
 *  schema collectors take the transitive closure of these through value
 *  objects' own fields (see `collectReachableTypes`). */
function* aggSchemaSeeds(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  ctx: BoundedContextIR,
): Generator<TypeIR> {
  for (const f of agg.fields) yield f.type;
  for (const d of agg.derived) yield d.type;
  // An event-sourced create's body is its own parameters, not the state fields.
  for (const c of agg.creates ?? []) for (const p of c.params) yield p.type;
  for (const op of agg.operations) {
    for (const p of op.params) yield p.type;
    // A value object named only inside an `or`-union return's variant.
    yield* wireSurfaceTypes(op.returnType, ctx);
  }
  for (const f of repo?.finds ?? []) for (const p of f.params) yield p.type;
  for (const part of agg.parts) {
    for (const f of part.fields) yield f.type;
    for (const d of part.derived) yield d.type;
  }
}

// ---------------------------------------------------------------------------
// `z.object({...}).openapi("Name").refine(...)` emitter.
//
// Same two-phase classification as the React side (api-builder.ts):
// recognised single-field shapes are absorbed into the inner field's
// zod chain (`z.string().min(N)`, …) so the published JSON-Schema
// body stays correct; cross-field / non-recognised invariants emit
// `.refine((data) => ..., { path, message })` chains AFTER the
// `.openapi("Name")` call so the schema's openapi metadata stays
// pinned to the same component name.
// ---------------------------------------------------------------------------
export function emitWireSchema(
  declPrefix: string, // e.g. `const Create<Agg>Request` or `const <VO>Schema`
  openapiName: string, // component name passed to `.openapi(...)`
  // `default` (when set) is the zod `.default(...)` literal; it is appended
  // AFTER the single-field invariant chain, because `.default(x)` returns a
  // `ZodDefault` that does not expose `.min`/`.max` — emitting
  // `.default(3).min(1)` is a type error that poisons the whole object
  // schema's inferred type (every `body.<field>` then becomes `unknown`).
  fields: { name: string; base: string; default?: string; optional?: boolean }[],
  invariants: InvariantIR[],
  available: ReadonlySet<string>,
  // How a cross-field refine computes `decimal` arithmetic (RS-37).  "exact"
  // renders it through decimal.js — only for a file whose `decimal.js` import
  // follows its body (this router's deferred import, the workflow router's
  // body scan); a caller without that stays "server-only" and leaves the rule
  // to the domain's exact check.
  decimal: RefineDecimalMode = "server-only",
  // A merge-patch body (RS-47): each rule is judged only when the body carries
  // every member it reads — `ruleMembers` — and the domain floor judges the
  // merged state otherwise.
  mergePatch = false,
): string[] {
  const ctx: ClassifyContext = { available };
  const chainByField = new Map<string, SingleFieldPattern[]>();
  const remaining: InvariantIR[] = [];
  for (const inv of invariants) {
    const taken = inv.message ? null : takeSingleFieldChain(inv, ctx, decimal);
    if (taken) {
      const list = chainByField.get(taken.field) ?? [];
      list.push(taken.pattern);
      chainByField.set(taken.field, list);
    } else {
      remaining.push(inv);
    }
  }
  const refines = remaining
    .map((inv) =>
      refineClauseFor(
        inv,
        ctx,
        decimal,
        mergePatch ? ruleMembers(inv, available) : undefined,
        T.Decimal,
      ),
    )
    .filter((s): s is string => s !== null);

  const out: string[] = [];
  out.push(`${declPrefix} = z.object({`);
  for (const f of fields) {
    let schema = f.base;
    const isPlainString = f.base === PLAIN_STRING_BASE;
    const patterns = chainByField.get(f.name);
    if (patterns) {
      // A DECLARED numeric bound is authoritative and lies inside int32, so the
      // structural int4 bound on THAT side would only stack a wider, redundant
      // one in front of it — `.min(-2147483648).min(1)` — and leave the
      // published `minimum` depending on which of two `.min` calls the OpenAPI
      // emitter reads last. Drop the side the invariant states and keep the
      // other: `precondition n > 0` bounds only the low side, so the int32
      // ceiling must stay or `2147483648` reaches the driver as a 500.
      const declaresMin = patterns.some((p) => p.kind === "min" || p.kind === "between");
      const declaresMax = patterns.some((p) => p.kind === "max" || p.kind === "between");
      if (declaresMin && declaresMax) schema = schema.replace(INT32_RANGE, "");
      else if (declaresMin) schema = schema.replace(INT32_MIN_CALL, "");
      else if (declaresMax) schema = schema.replace(INT32_MAX_CALL, "");
      for (const p of orderSingleFieldPatterns(patterns))
        schema = chainSingleFieldNative(schema, p, f.name);
      // Every limit is CHECKED as a refine carrying its catalog code, which
      // zod cannot describe to the OpenAPI emitter — re-declare the bounds so
      // `/openapi.json` still publishes the `minimum`/`maxLength`/`pattern`
      // the native checks did (a length in code points, per code-point.ts).
      const meta = openapiLimitMeta(patterns);
      if (meta) schema = `${schema}.openapi({ ${meta.join(", ")} })`;
    }
    // The NUL guard goes on LAST of the checks, after any declared regex or
    // length bound, matching `orderSingleFieldPatterns`.  zod 4 (the Hono
    // pin) keeps the `ZodString` type through `.refine`, so the position is
    // free there; under zod 3 `.refine()` returns a `ZodEffects` WRAPPER with
    // no `.regex`/`.min`/`.max`, and the shared zod-refine helpers still order
    // for that stricter major.
    if (isPlainString) schema = `${schema}${NO_NUL}`;
    // `.default(...)` / `.optional()` last: each wraps the (now constrained)
    // schema in a ZodDefault / ZodOptional, so any `.min`/`.max` must already
    // be applied above.  A server-sourced default (`now()`/`currentUser.*`) is
    // wire-OPTIONAL (the server applies the real value per-request in the
    // create handler) rather than carrying a frozen `.default(...)` literal.
    if (f.default !== undefined) schema = `${schema}.default(${f.default})`;
    else if (f.optional) schema = `${schema}.optional()`;
    out.push(`  ${f.name}: ${schema},`);
  }
  out.push(`}).openapi("${openapiName}")${refines.join("")};`);
  return out;
}

/** Lift each `precondition` statement on an operation to an
 *  `InvariantIR` so the same classification + refine pipeline
 *  handles wire-translatable preconditions for `<Op>Request`. */
export function preconditionsAsInvariants(op: OperationIR): InvariantIR[] {
  const out: InvariantIR[] = [];
  for (const s of op.statements) {
    if (s.kind === "precondition") {
      out.push({ expr: s.expr, source: s.source, message: s.message });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// wire → domain conversion
//
// Wraps each Zod-validated wire value into the typed argument the
// domain factory / operation expects: brand `X id` strings via
// `Ids.<X>Id(...)`, instantiate value objects via `new <Vo>(...)`,
// recurse into arrays / optionals.  Mirrors the .NET path's
// `wireToCommandArgument` (see dotnet/dto-mapping.ts) so request
// handling stays symmetric across backends.
// ---------------------------------------------------------------------------

/** A request field filled from its server-sourced default when the body omits
 *  it: the body's value when sent, else the default evaluated for this request.
 *  `renderTsExpr` yields the DOMAIN-typed value (`new Date()`, not the wire ISO
 *  string), matching the factory's and the command record's expected type. */
export function serverDefaultCoalesce(wireSrc: string, wire: string, dflt: ExprIR): string {
  return `${wireSrc} !== undefined ? ${wire} : ${renderTsExpr(dflt)}`;
}

export function wireToDomainExpr(
  expr: string,
  t: TypeIR,
  ctx?: BoundedContextIR,
  /** The caller validated the body against the union's schema
   *  (`recordSchemaDecl`), so a named union is rebuilt arm by arm; without one
   *  it passes through as parsed. */
  unions = false,
): string {
  const bytes = bytesType(t);
  if (bytes) {
    const decoded = `new Uint8Array(Buffer.from(${bytes.optional ? "v" : expr}, "base64"))`;
    return bytes.optional
      ? `(${expr} == null ? null : ((v: string) => ${decoded})(${expr}))`
      : decoded;
  }
  const info = wireTypeInfo(t, "request");
  if (info.isNullable) {
    return `(${expr} == null ? null : ${wireToDomainExpr(expr, peelNullable(t), ctx, unions)})`;
  }
  if (info.isCollection) {
    // Explicit `any` — same rationale as zod-refine.ts's `.refine((data: any)
    // => …)`: the request body's zod-inferred element type doesn't always
    // survive TS's contextual-typing chain under the pinned TS/zod versions
    // (TS7006 under `strict`), so an un-annotated `(e) =>` here isn't reliably
    // inferred. The real safety is the zod runtime validation upstream of
    // this conversion, not this expression's static type.
    // An object literal is parenthesised: a bare `{` after `=>` is a block.
    const element = wireToDomainExpr("e", peelCollection(t), ctx, unions);
    return `${expr}.map((e: any) => ${element.startsWith("{") ? `(${element})` : element})`;
  }
  switch (info.refKind) {
    case "primitive":
      return expr;
    case "id":
      return `${T.Ids}.${info.idTarget}Id(${expr})`;
    case "enum":
      return expr;
    case "valueObject": {
      // VO ctor args follow the DSL's field declaration order.  Walk
      // ctx.valueObjects to find the field list; bare-name fallback
      // covers the (rare) case where ctx isn't threaded.
      const vo = ctx ? findValueObjectInScope(ctx, info.base) : undefined;
      if (!vo) return `new ${info.base}(${expr})`;
      const args = vo.fields
        .map((f) => wireToDomainExpr(`${expr}.${f.name}`, f.type, ctx))
        .join(", ");
      return `new ${info.base}(${args})`;
    }
    case "entity": {
      // A declared record PAYLOAD — the workflow explicit-command param
      // (`create(c: FileClaim)`, #2864 D7/T2).  A payload has no domain CLASS
      // on this backend, so its domain form is a plain object whose fields are
      // each coerced: an `X id` field has to arrive branded, or the first
      // `Agg.create({ ref: c.<idField> })` downstream is a TS2322
      // (`string` is not assignable to `CargoId`).  Every other `entity` here
      // is a containment part, which keeps the pass-through.
      const pl = ctx?.payloads.find((p) => p.name === info.base);
      if (!pl) return expr;
      if (pl.variants) return unions ? unionWireToDomain(expr, pl.variants, ctx!) : expr;
      const entries = pl.fields
        .map((f) => `${f.name}: ${wireToDomainExpr(`${expr}.${f.name}`, f.type, ctx)}`)
        .join(", ");
      return `{ ${entries} }`;
    }
    case "provenanced":
      // Unreachable: request-side only (see `zodFor`).  The domain keeps the
      // scalar — the carrier is a serialization shape, not an in-memory one.
      throw new Error(PROVENANCED_REQUEST_ERROR);
  }
}

/** A named union off the tagged `type` wire: each arm rebuilt with its own
 *  fields coerced, a scalar arm's under `value`. */
function unionWireToDomain(expr: string, variants: TypeIR[], ctx: BoundedContextIR): string {
  const arms = variants.map((v) => {
    const tag = JSON.stringify(variantTag(v));
    // A value-object arm is the object itself, tagged: its domain type keeps
    // the class's members.
    if (v.kind === "valueobject")
      return {
        tag,
        object: `Object.assign(${wireToDomainExpr("u", v, ctx)}, { type: ${tag} as const })`,
      };
    const record = v.kind === "entity" ? ctx.payloads.find((p) => p.name === v.name) : undefined;
    const data = record
      ? record.fields.map((f) => `${f.name}: ${wireToDomainExpr(`u.${f.name}`, f.type, ctx)}`)
      : v.kind === "none"
        ? []
        : [`value: ${wireToDomainExpr("u.value", v, ctx)}`];
    return { tag, object: `{ ${[`type: ${tag} as const`, ...data].join(", ")} }` };
  });
  const last = arms.pop()!;
  const chain = arms.map((a) => `u.type === ${a.tag} ? ${a.object} : `).join("");
  return `((u: any) => ${chain}${last.object})(${expr})`;
}

/** The shared lineage schema a provenanced field's `<field>_provenance` key
 *  references, declared in every routes module whose schemas name it. */
export const PROVENANCE_LINEAGE_DECL = `const ProvenanceLineage = z.object({ snapshotId: z.string(), target: z.object({ type: z.string(), field: z.string() }), inputs: z.array(z.object({ path: z.string(), value: z.unknown() })), computedValue: z.unknown() }).openapi("ProvenanceLineage");`;

/** One `key: <encoded>` entry of a union variant's wire re-encode: a money
 *  leaf through the money codec, an instant leaf through the canonical instant
 *  spelling, a value object rebuilt as its own fields with those positions
 *  encoded in turn. */
export function tsMoneyEntry(k: UnionMoneyKey, recv: string): string {
  const access = `${recv}.${k.key}`;
  const wire =
    k.kind === "vo"
      ? `{ ...${k.redacts ? `(${access} as unknown as { toJSON(): object }).toJSON()` : access}, ${k.fields.flatMap((f) => (f.money && tsNeedsEncode(f.money) ? [tsMoneyEntry(f.money, access)] : [])).join(", ")} }`
      : k.kind === "instant"
        ? tsInstantWire(access)
        : numericEncode(TS_NUMERIC, "money", "dto-map", access);
  return `${k.key}: ${k.optional ? `${access} == null ? null : ${wire}` : wire}`;
}

/** True when `k` is, or holds, a money or instant position — a value whose
 *  JS serialization is not its wire spelling. */
export function tsNeedsEncode(k: UnionMoneyKey): boolean {
  if (k.kind === "money" || k.kind === "instant") return true;
  return k.fields.some((f) => f.money !== undefined && tsNeedsEncode(f.money));
}
