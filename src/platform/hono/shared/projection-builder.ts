import { ref, spellMarkers } from "../../../generator/_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { renderHonoLogCall, renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import {
  camelId,
  DOMAIN_NAMES,
  opProjectionGet,
  opProjectionList,
  SCHEMA_NAMES,
} from "../../../generator/_symbols/plan.js";
import { mikroProjectionRowClass } from "../../../generator/typescript/emit/mikroorm.js";
import { authModule, barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import {
  needsWireProjection,
  RAW_INSTANT_FN,
  rawDecimalFields,
  rawInstantFields,
  rawRowWireExpr,
  rawRowWireObject,
  renderRawInstantHelper,
} from "../../../generator/typescript/raw-row-wire.js";
import { renderTsExpr, type TsRenderContext } from "../../../generator/typescript/render-expr.js";
import { refsTsSymbol, T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import { tsNotFoundThrow } from "../../../generator/typescript/wire-policy-ts.js";
import {
  type FoldTenancy,
  foldFloorTerms,
  foldTenancyFor,
  foldTenantColumns,
} from "../../../ir/enrich/fold-tenancy.js";
import {
  DELIVERY_ENVELOPE,
  type DeliveryRow,
  projectionOrderKey,
} from "../../../ir/plan/delivery.js";
import { servesDerivedRoute } from "../../../ir/plan/derived-surface.js";
import { ladderPredicates, projectionLadder } from "../../../ir/plan/gate-ladder.js";
import {
  contextReceivesDurable,
  type FoldRowSeed,
  type FoldStep,
  foldConsumerKey,
  foldRowHoldsValue,
  foldRowSeeds,
  foldSteps,
  foldsDedupe,
  inboxClaimSql,
  inboxPurgeSql,
} from "../../../ir/plan/index.js";
import { projectionRowMasks } from "../../../ir/plan/mask-points.js";
import { projectionRouteStatuses } from "../../../ir/plan/read-route-status.js";
import { foldReadRungs } from "../../../ir/plan/row-scope.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";
import { isFlattenedValueObject, voLeaves } from "../../../ir/plan/value-object-columns.js";
import type {
  EnrichedBoundedContextIR,
  ExprIR,
  ProjectionIR,
  ProjectionOnIR,
  SystemIR,
  TypeIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, isMaterializedProjection } from "../../../ir/types/loom-ir.js";
import {
  collectReachableTypes,
  enumPool,
  orderValueObjectsByDependency,
  valueObjectPool,
} from "../../../ir/util/reachable-types.js";
import {
  reasonPhrase,
  wireCode,
  wireFixedDetail,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import {
  OUTBOX_PURGE_INTERVAL_SECONDS,
  OUTBOX_RETENTION_DEFAULT_DAYS,
  OUTBOX_RETENTION_ENV,
} from "../../../util/channels.js";
import { plural, snake } from "../../../util/naming.js";
import { PRINCIPAL_OPERATING_ORG } from "../../../util/principal.js";
import { noticeType } from "../../../util/read-model-notice.js";
import { emitWireSchema, zodFor, zodForResponse } from "./routes-builder.js";

const N = DOMAIN_NAMES.ts;

/** The principal member a fold's tenant floor compares against.  With the
 *  operating-scope switch gate on, that is the org the request operates in, as
 *  every `tenantOwned` table's filter reads it; a header or path tenant has no
 *  claim at all.  Without the gate the home org's claim is the only org. */
const floorMember = (claim: string, operatingScope: boolean): string =>
  operatingScope ? PRINCIPAL_OPERATING_ORG : claim;

/** A scoped fold row's read scope as a drizzle condition over `table`
 *  (`eq(table.tenantId, String(requireCurrentUser().<member>))`), or null when
 *  the fold is unscoped. */
function drizzleFoldScope(
  t: FoldTenancy | undefined,
  table: string,
  rungs: readonly ExprIR[],
  operatingScope: boolean,
): string | null {
  if (!t) return null;
  const terms = foldFloorTerms(t).map(
    (f) =>
      `${TS.eq}(${table}.${f.field}, String(${TS.requireCurrentUser}().${floorMember(f.claim, operatingScope)}))`,
  );
  const floor = terms.length === 1 ? terms[0]! : `${TS.and}(${terms.join(", ")})`;
  const across = foldRungTest(rungs);
  return across === undefined ? floor : `(${across} ? undefined : ${floor})`;
}

/** The `crossTenant` rungs on a fold as one TS boolean over the request
 *  principal, or undefined when the fold has none. */
function foldRungTest(rungs: readonly ExprIR[]): string | undefined {
  if (rungs.length === 0) return undefined;
  return rungs
    .map(
      (r) =>
        `(${renderTsExpr(r, { thisName: "this", principalExpr: `${TS.requireCurrentUser}()` })})`,
    )
    .join(" || ");
}

/** The same scope as MikroORM filter-object entries. */
function mikroFoldScope(
  t: FoldTenancy | undefined,
  rungs: readonly ExprIR[],
  operatingScope: boolean,
): string[] {
  if (!t) return [];
  const terms = foldFloorTerms(t).map(
    (f) => `${f.field}: String(${TS.requireCurrentUser}().${floorMember(f.claim, operatingScope)})`,
  );
  const across = foldRungTest(rungs);
  return across === undefined ? terms : [`...(${across} ? {} : { ${terms.join(", ")} })`];
}

/** The `db` handle's TS type in an emitted projection function signature —
 *  `EntityManager` under the MikroORM adapter (`persistence: mikroorm`), the
 *  Drizzle `NodePgDatabase` otherwise.  Threaded from `buildProjectionsFile`
 *  (mirrors the workflow builder's `wfDbType`). */
const projDbType = (usingMikro: boolean): string =>
  usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof schema>`;

// ---------------------------------------------------------------------------
// Hono projection emission (projection.md) — `http/projections.ts`.
//
// A projection is the passive read-half of an event-sourced workflow, so this
// mirrors the workflow saga runtime (`workflow-builder.ts`) with the command
// side removed:
//   - one pure FOLD handler per (projection, event): load-or-allocate the row
//     keyed by the correlation column, apply the fold assignments against a
//     `state` object, upsert.  Every handler allocates (a projection has no
//     route-or-drop split — the first event for a key creates the row).
//   - `projectionTee(db, inner)` — a dispatcher DECORATOR (like `realtimeTee`)
//     that routes each dispatched event to the matching folds, then delegates.
//     Composing rather than modifying the workflow dispatcher keeps saga output
//     byte-identical.
//   - read routes: GET /<snake> (list) + /<snake>/{key} (by correlation id),
//     serialised through the projection `wireShape`.  Mounted under
//     `/api/projections` by `createApp`.
//
// Non-key read-model columns are nullable (a fold upserts a partial row until
// every contributing event arrives), so the allocate literal is just the key.
// ---------------------------------------------------------------------------

/** Emit `http/projections.ts` for a context that declares ≥1 projection.
 *  Empty string when none (the file is then not written).
 *
 *  `usingMikro` (`persistence: mikroorm`): the read-model store runs on the
 *  MikroORM EntityManager over the generated `<Proj>Row` entities (db/entities.ts)
 *  instead of Drizzle — load/save via `em.findOne`/`em.upsert`, routes via
 *  `em.find`/`em.findOne` (mirrors the workflow builder's `usingMikro` branch). */
export function buildProjectionsFile(
  ctx: EnrichedBoundedContextIR,
  /** Where the deployable keeps its system tables. */
  tables: SystemTables,
  usingMikro = false,
  /** The deployable's consumers run the redelivery dedupe
   *  (`channelPlan(...).receivesDurable`).  Absent → this context hosts a
   *  durable channel. */
  receivesDurable: boolean = contextReceivesDurable(ctx),
  /** The system: each fold's consumer-inbox key names its declaring context
   *  (`foldConsumerKey`). */
  sys?: SystemIR,
  /** The delivery rows each durable event writes (`deliveryRows`), by event:
   *  a relayed event names its row's destination and runs only that fold. */
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  /** The database a projection's folds and readers run on, on a deployable
   *  keeping state in several (`ownHandle`); absent with one. */
  databaseOf: (p: ProjectionIR) => string | undefined = () => undefined,
  /** The deployable runs a broker consumer (`channelPlan(...).runsBrokerConsumer`),
   *  which must see a fold's failure to retry and park the message. */
  consumed = false,
  /** The deployable emits the operating-scope switch gate
   *  (`orgContextPlan(...).gate`). */
  operatingScope = false,
  /** Projections whose completion notice a ui listens to (`readModelNotices`):
   *  their folds answer the row they wrote and the tee announces it. */
  noticed: ReadonlySet<string> = new Set(),
): string {
  // FOLDED (materialized) projections only — the event-folded read model with a
  // physical row table + by-key routes.  Query-time projections
  // (read-path-architecture.md rev.13) have no folds / table and are emitted by
  // `buildQueryProjectionsFile` (http/query-projections.ts) instead.
  const folded = ctx.projections.filter(isMaterializedProjection);
  if (folded.length === 0) return "";

  // EVERY declared fold is emitted and routed, carried by a `channel` or not
  // (**D-PROJECTION-IMPLICIT-SUB**): `on(e: E)` IS the subscription, and a
  // channel decides cross-deployable delivery and durability rather than whether
  // a handler runs.  This emitter briefly filtered by `ctx.eventSubscriptions`
  // (G2646) to agree with `loom.projection-event-uncarried`'s claim that an
  // uncarried fold "never runs and the read-model row is never written" — the
  // decision went the other way: the warning is gone and the other four backends
  // dispatch the uncarried fold too (corpus `projection-implicit-sub.ddd`).
  //
  // Reading the handler list off the projection rather than off
  // `ctx.eventSubscriptions` also removes a trap: the ENRICHER-stored
  // `eventSubscriptions` is derived without projections
  // (`enrichContext` passes only channels + workflows), so the filter answered
  // differently depending on which context variant the caller had merged.
  const foldHandlers = (p: ProjectionIR): ProjectionOnIR[] => p.handlers;

  // A durably delivered event can arrive twice with one id: each fold then
  // claims `(projection, event_id)` in the inbox before it applies.
  const dedupe = foldsDedupe(ctx, receivesDurable);
  const body: string[] = [];
  for (const p of folded) body.push(...emitResponseSchemas(p), "");
  for (const p of folded) {
    // A projection with no `on` handler at all keeps its READ surface (the row
    // table and its routes still exist — the model declared them) but emits no
    // fold and no load/save helpers, which would otherwise be dead code the
    // generated-project lint rejects.
    const hs = foldHandlers(p);
    if (hs.length === 0) continue;
    body.push(...emitStateHelpers(p, ctx, usingMikro), "");
    for (const h of hs) {
      const key = dedupe ? foldConsumerKey(sys, ctx, p.name, h.event) : undefined;
      body.push(
        ...emitFoldHandler(p, h, tables, usingMikro, ctx, key, databaseOf(p), noticed.has(p.name)),
        "",
      );
    }
  }
  body.push(
    ...emitProjectionTee(folded, foldHandlers, usingMikro, delivery, consumed, noticed),
    "",
  );
  body.push(...emitProjectionRoutes(folded, usingMikro, ctx, databaseOf, operatingScope));
  const bodyText = body.join("\n");

  // Enum zod schemas are inlined (a `<E>Schema` referenced by a response DTO);
  // enum VALUE objects (`<E>.Case` in a fold) are imported from the domain.
  // Both derived by intersecting the ctx enums with the emitted text so the
  // import/decl lines stay free of dead names (the generated-code Biome gate).
  // Value-object schemas the response DTOs reference.  Emitted BEFORE the enum
  // scan below reads `bodyText`, because a `<Vo>Schema` body may itself name a
  // `<Enum>Schema` — an enum reachable only THROUGH a value object would
  // otherwise go undeclared, the same TS2304 one level down.
  const voSchemaDecls = collectUsedValueObjects(folded, ctx).flatMap((vo) =>
    emitWireSchema(
      `const ${vo.name}Schema`,
      `${vo.name}`,
      vo.fields.map((f) => ({ name: f.name, base: zodFor(f.type) })),
      vo.invariants,
      new Set(vo.fields.map((f) => f.name)),
    ),
  );
  const bodyAndVos = `${voSchemaDecls.join("\n")}\n${bodyText}`;
  const enumSchemaDecls = enumPool(ctx)
    .filter((e) => bodyAndVos.includes(`${e.name}Schema`))
    .map(
      (e) =>
        `const ${e.name}Schema = z.enum([${e.values.map((v) => `"${v}"`).join(", ")}]).openapi("${e.name}");`,
    );
  // Enum values read in the body, and value-object classes a fold seed
  // constructs (`new Stamp(...)`), both live in the domain value-objects module.
  const enumValueImports = [
    ...enumPool(ctx)
      .filter((e) => new RegExp(`\\b${e.name}\\.`).test(bodyText))
      .map((e) => e.name),
    ...valueObjectPool(ctx)
      .filter((vo) => new RegExp(`\\bnew ${vo.name}\\(`).test(bodyText))
      .map((vo) => vo.name),
  ];
  const enumValueImportLine =
    enumValueImports.length > 0
      ? `import { ${enumValueImports.join(", ")} } from "${barrel("value-objects")}";`
      : null;

  // Persistence-layer imports: the MikroORM store branch reads/upserts the
  // generated `<Proj>Row` entities via the EntityManager (db/entities.ts); the
  // default Drizzle branch selects/inserts the `<Proj>` table (db/schema.ts).
  const persistenceImports = usingMikro
    ? [`import { ${folded.map(mikroProjectionRowClass).join(", ")} } from "${barrel("entities")}";`]
    : [
        'import type { NodePgDatabase } from "drizzle-orm/node-postgres";',
        `import * as schema from "${barrel("schema")}";`,
      ];

  return (
    [
      "// Auto-generated.",
      'import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";',
      ...persistenceImports,
      `import { type DomainEventDispatcher } from "${barrel("events")}";`,
      tsImportSlot(NODE_MODULES.realtime),
      // The `Events.<Name>` namespace is referenced only by fold handlers and
      // the tee's `switch`.  With no CARRIED fold the tee is the identity
      // decorator, so nothing names it — and an unused import is an error under
      // the generated-project Biome config (`noUnusedImports`).
      bodyText.includes("Events.") ? `import type * as Events from "${barrel("events")}";` : null,
      // `ForbiddenError` only when a projection actually declares a `requires`
      // gate — an unused import fails the generated-code Biome gate.
      spellMarkers(bodyText).includes("ForbiddenError")
        ? `import { AggregateNotFoundError, ForbiddenError } from "${NODE_MODULES.errors}";`
        : `import { AggregateNotFoundError } from "${NODE_MODULES.errors}";`,
      `import { ProblemDetails, problemParams } from "${NODE_MODULES.problemDetails}";`,
      // decimal.js only when a money column is actually folded through
      // `Decimal` arithmetic — an unused import is an error under the
      // generated-project Biome config.
      refsTsSymbol(bodyText, "Decimal") ? 'import Decimal from "decimal.js";' : null,
      enumValueImportLine,
      "",
      ...(enumSchemaDecls.length > 0 ? [...enumSchemaDecls, ""] : []),
      ...(voSchemaDecls.length > 0 ? [...voSchemaDecls, ""] : []),
      // The raw-row canonical-instant helper, only when a route actually calls it
      // — an unused function is an error under the generated-project Biome config
      // (the same rule that gates every import line above).
      ...(bodyText.includes(`${RAW_INSTANT_FN}(`) ? [...renderRawInstantHelper(), ""] : []),
      bodyText,
    ]
      .filter((l) => l !== null)
      .join("\n") + "\n"
  );
}

/** Type seeds this file names a `<Vo>Schema` / `<Enum>Schema` for: the folded
 *  projections' response DTOs (`emitResponseSchemas` → `zodForResponse` over
 *  `wireShape`).  The id-source row is the correlation token, emitted as a bare
 *  `z.string()`, so it names no schema and is not seeded — over-seeding would
 *  emit an unused `const` and trip the generated-code Biome gate.
 *
 *  The WORKFLOW emitter grew exactly this (`workflowSchemaSeeds`, #2864 D4: a
 *  workflow whose state carried an enum emitted `ClaimStateSchema` with nothing
 *  declaring it, TS2304).  The projection emitter never did — its enum schemas
 *  are derived by scanning the assembled body text for `<Enum>Schema`, which
 *  catches an enum but has no value-object equivalent at all, so `st: Stamp`
 *  emitted `st: StampSchema.nullish()` over an undeclared name. */
function* projectionSchemaSeeds(folded: readonly ProjectionIR[]): Generator<TypeIR> {
  for (const p of folded) {
    for (const f of p.wireShape ?? []) {
      if (f.source !== "id") yield f.type;
    }
  }
}

/** The value objects those seeds reach, transitively (a `<Vo>Schema` body names
 *  the schema of each of its own fields). */
function collectUsedValueObjects(
  folded: readonly ProjectionIR[],
  ctx: EnrichedBoundedContextIR,
): ValueObjectIR[] {
  const pool = valueObjectPool(ctx);
  const { valueObjects } = collectReachableTypes(projectionSchemaSeeds(folded), pool);
  // Dependency order — see `collectUsedValueObjects` in routes-builder.ts.
  return orderValueObjectsByDependency(pool.filter((v) => valueObjects.has(v.name)));
}

/** The response DTO (one row) + its list carrier, over the projection's wire
 *  shape — the correlation field as an id string, then the state properties. */
function emitResponseSchemas(p: ProjectionIR): string[] {
  const T = N.type(p.name);
  const out = [`const ${T}Response = z.object({`];
  for (const f of p.wireShape ?? []) {
    if (f.source === "id") out.push(`  ${f.name}: z.string(),`);
    else out.push(`  ${f.name}: ${zodForResponse(f.type, true)},`);
  }
  out.push(`}).openapi("${T}Response");`);
  out.push(
    `const ${SCHEMA_NAMES.listResponse(p.name)} = z.array(${T}Response).openapi("${SCHEMA_NAMES.listResponse(p.name)}");`,
  );
  return out;
}

/** `type <T>State` + load/save helpers over the projection's read-model store
 *  (mirrors `emitWorkflowStateHelpers`).  MikroORM: the correlation Row IS the
 *  state type — load reads by the correlation PK (`findOne`), save upserts on it
 *  (`em.upsert`).  Drizzle: the `$inferInsert` row type over the projection table. */
function emitStateHelpers(
  p: ProjectionIR,
  ctx: EnrichedBoundedContextIR,
  usingMikro = false,
): string[] {
  const T = N.type(p.name);
  const corr = p.correlationField;
  const dbType = projDbType(usingMikro);
  // A tenant-scoped fold row is keyed by `(tenant, key)`: the load takes the
  // event's tenant beside the key, and the upsert conflicts on both.
  const tenancy = foldTenancyFor(p);
  const tenantCol = tenancy ? foldTenantColumns(tenancy).tenant.field : undefined;
  const tenantParam = tenantCol ? [`  tenant: string,`] : [];
  if (usingMikro) {
    const rowClass = mikroProjectionRowClass(p);
    const where = tenantCol ? `{ ${corr}: key, ${tenantCol}: tenant }` : `{ ${corr}: key }`;
    return [
      `type ${T}State = ${rowClass};`,
      `async function load${T}(`,
      `  db: ${dbType},`,
      `  key: string,`,
      ...tenantParam,
      `): Promise<${T}State | undefined> {`,
      `  const row = await db.findOne(${rowClass}, ${where});`,
      `  return row ?? undefined;`,
      `}`,
      `async function save${T}(db: ${dbType}, state: ${T}State): Promise<void> {`,
      `  await db.upsert(${rowClass}, state);`,
      `}`,
    ];
  }
  const table = `schema.${N.stem(plural(p.name))}`;
  const where = tenantCol
    ? `${TS.and}(${TS.eq}(${table}.${corr}, key), ${TS.eq}(${table}.${tenantCol}, tenant))`
    : `${TS.eq}(${table}.${corr}, key)`;
  const target = tenantCol ? `[${table}.${tenantCol}, ${table}.${corr}]` : `${table}.${corr}`;
  // The fold seeds every field it holds, so a handler body reads those as their
  // declared non-null type though the insert row types the column optional and
  // nullable (the same narrowing `<T>Row` applies to a read).
  const ins = `typeof ${table}.$inferInsert`;
  const held = p.stateFields
    .filter((f) => foldRowHoldsValue(f) && !isFlattenedValueObject(f.type, ctx))
    .map((f) => JSON.stringify(f.name));
  const stateType =
    held.length === 0
      ? ins
      : `Omit<${ins}, ${held.join(" | ")}> & { [K in ${held.join(" | ")}]-?: NonNullable<(${ins})[K]> }`;
  return [
    `type ${T}State = ${stateType};`,
    `async function load${T}(`,
    `  db: ${dbType},`,
    `  key: string,`,
    ...tenantParam,
    `): Promise<${T}State | undefined> {`,
    `  const rows = await db.select().from(${table}).where(${where}).limit(1);`,
    `  return rows[0] as ${T}State | undefined;`,
    `}`,
    `async function save${T}(db: ${dbType}, state: ${T}State): Promise<void> {`,
    `  await db.insert(${table}).values(state).onConflictDoUpdate({ target: ${target}, set: state });`,
    `}`,
  ];
}

/** One pure fold: load-or-allocate the row for the event's key, apply the
 *  assignment folds against `state` (this-props render as `state.<field>`),
 *  upsert. */
function emitFoldHandler(
  p: ProjectionIR,
  h: ProjectionOnIR,
  tables: SystemTables,
  usingMikro = false,
  ctxDecls?: EnrichedBoundedContextIR,
  /** The fold's consumer-inbox key (`foldConsumerKey`) when it claims durably
   *  delivered events; absent, it claims nothing. */
  consumerKey?: string,
  /** The projection's database, on a deployable with several: the fold takes
   *  its handle through `onDatabase` at entry. */
  database?: string,
  /** The fold answers the row it wrote, for the completion notice. */
  announced = false,
): string[] {
  const T = N.type(p.name);
  const corr = p.correlationField;
  // Key: the `by <expr>` extractor, else the event field name-matching the key.
  const orderKey = projectionOrderKey(p, h);
  const keyExpr =
    orderKey?.kind === "expr"
      ? renderTsExpr(orderKey.expr, { thisName: "state" })
      : `${N.binding(h.param)}.${corr}`;
  // Allocate for a not-yet-seen key: the correlation column plus each column's
  // starting value (`foldRowSeeds`); every other column starts null.  Under
  // MikroORM the state type is the `<Proj>Row` class (definite-assignment
  // fields), so a bare `{ corr }` literal doesn't satisfy it — seed a fresh
  // UNMANAGED instance via `Object.assign` (typed `Row & { corr }` → `Row`, no
  // cast; unmanaged, so no identity-map entry until the upsert).  Drizzle's
  // `$inferInsert` makes nullable columns optional and accepts the bare literal.
  // A tenant-scoped fold (`fold-tenancy.ts`) reads the event's tenant from
  // its metadata — the dispatching frame's event origin (the raising request,
  // or the frame the relay / consumer / stream append opened) — keys the row
  // by it and stamps it on allocation.  An event with no tenant (raised
  // outside any principal) has no tenant's row to fold into.
  const tenancy = foldTenancyFor(p);
  const cols = tenancy ? foldTenantColumns(tenancy) : undefined;
  // A value-object default is bound once and spread over its leaf columns,
  // exactly as a fold write of the same field stores it.
  const seeds = foldRowSeeds(p).map((sd) => {
    if (sd.kind === "default" && ctxDecls && isFlattenedValueObject(sd.field.type, ctxDecls)) {
      const tmp = `__seed_${sd.field.name}`;
      return {
        pre: [`  const ${tmp} = ${renderTsExpr(sd.expr, { thisName: "state" })};`],
        entries: voLeafValues(sd.field.name, sd.field.type, ctxDecls, tmp).map(
          (l) => `${l.prop}: ${l.value}`,
        ),
      };
    }
    return { pre: [] as string[], entries: [`${sd.field.name}: ${tsRowSeed(sd)}`] };
  });
  const seed = [
    `${corr}: __key`,
    ...(cols ? [`${cols.tenant.field}: __tenant`] : []),
    ...seeds.flatMap((sd) => sd.entries),
  ].join(", ");
  const allocate = usingMikro
    ? `Object.assign(new ${mikroProjectionRowClass(p)}(), { ${seed} })`
    : `{ ${seed} }`;
  const out = [
    `export async function fold${h.event}Into${T}(`,
    `  ${database === undefined ? "db" : "__given"}: ${projDbType(usingMikro)},`,
    `  ${N.binding(h.param)}: Events.${h.event},`,
    announced ? `): Promise<{ key: string; tenant?: string } | undefined> {` : `): Promise<void> {`,
    ...(database === undefined ? [] : [`  const db = ${ownHandle(database, "__given")};`]),
    ...(cols
      ? [
          `  const __origin = ${TS.currentEventOrigin}();`,
          `  const __tenant = __origin?.tenant;`,
          announced
            ? `  if (__tenant == null) return undefined;`
            : `  if (__tenant == null) return;`,
        ]
      : []),
    `  const __key = ${keyExpr};`,
    ...seeds.flatMap((sd) => sd.pre),
    // Set only once the row is saved, so a redelivered event announces nothing.
    ...(announced ? [`  let __row: { key: string; tenant?: string } | undefined;`] : []),
    // MikroORM: the fold loads and upserts through its own fork, so a write
    // the database refuses is dropped with the fork instead of staying in a
    // shared identity map where a later read would serve it.
    ...(usingMikro ? [`  const __em = db.fork();`] : []),
  ];
  const apply = (handle: string, indent: string): string[] => [
    `${indent}const state = (await load${T}(${handle}, __key${cols ? ", __tenant" : ""})) ?? ${allocate};`,
    ...foldSteps(p, h).map(
      (step) => `${indent}${renderFoldStep(step, foldContext(p), ctxDecls).trimStart()}`,
    ),
    `${indent}await save${T}(${handle}, state);`,
    ...(announced
      ? [`${indent}__row = { key: String(__key)${cols ? ", tenant: __tenant" : ""} };`]
      : []),
  ];
  const close = [...(announced ? [`  return __row;`] : []), `}`];
  if (consumerKey === undefined) {
    out.push(...apply(usingMikro ? "__em" : "db", "  "), ...close);
    return out;
  }
  // The inbox claim and the row save commit together: a redelivered event
  // finds its claim and changes nothing; a failed save releases it.
  out.push(
    `  const __eventId = (${N.binding(h.param)} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey};`,
  );
  if (usingMikro) {
    out.push(
      `  await __em.transactional(async (__tx) => {`,
      `    if (__eventId !== undefined) {`,
      `      const __claimed = await __tx.execute(${JSON.stringify(inboxClaimSql("?", "?", true, tables))}, [${JSON.stringify(consumerKey)}, __eventId]);`,
      `      if (__claimed.length === 0) return;`,
      `    }`,
      ...apply("__tx", "    "),
      `  });`,
    );
  } else {
    out.push(
      `  await db.transaction(async (__tx) => {`,
      `    const __db = __tx as unknown as ${TT.NodePgDatabase}<typeof schema>;`,
      `    if (__eventId !== undefined) {`,
      `      const __claimed = await __db.execute(${TS.sql}\`${inboxClaimSql(`\${${JSON.stringify(consumerKey)}}`, "${__eventId}", true, tables)}\`);`,
      `      if (__claimed.rows.length === 0) return;`,
      `    }`,
      ...apply("__db", "    "),
      `  });`,
    );
  }
  out.push(...close);
  return out;
}

/** A fresh row's starting value for one column, in the column's stored
 *  representation (decimal and money columns hold strings). */
function tsRowSeed(sd: FoldRowSeed): string {
  if (sd.kind === "default") {
    return toColumn(sd.field.type, renderTsExpr(sd.expr, { thisName: "state" }));
  }
  switch (sd.zero) {
    case "int":
      return "0";
    case "decimal":
    case "money":
      return `"0"`;
    case "bool":
      return "false";
    case "string":
      return `""`;
    case "list":
      return "[]";
    default: {
      const _exhaustive: never = sd.zero;
      return _exhaustive;
    }
  }
}

/** One fold step (`foldSteps`) as TypeScript against the loaded row `state`. */
/** The fold's render context: a state field read in an expression is the
 *  domain value, decoded from the column representation `toColumn` stores. */
function foldContext(p: ProjectionIR): TsRenderContext {
  const types = new Map(p.stateFields.map((f) => [f.name, f.type] as const));
  return {
    thisName: "state",
    propExpr: (name) => {
      const t = types.get(name);
      const prim = unwrapOptional(t);
      if (prim?.kind !== "primitive" || (prim.name !== "money" && prim.name !== "decimal"))
        return undefined;
      const column = `state.${name}`;
      const value = numericEncode(TS_NUMERIC, prim.name, "repo-read", `${column} ?? 0`);
      return t?.kind === "optional" ? `(${column} == null ? null : ${value})` : value;
    },
  };
}

function renderFoldStep(
  step: FoldStep,
  ctx: TsRenderContext,
  /** The hosting context — needed only to resolve a value-object field's leaf
   *  columns (`ir/plan/value-object-columns.ts`); absent leaves every field on its single prop. */
  voFields?: EnrichedBoundedContextIR,
): string {
  switch (step.kind) {
    case "set": {
      const field = step.field;
      const rendered = renderTsExpr(step.value, ctx);
      // A VALUE-OBJECT field is not one column — the row holds one prop per leaf
      // (`st_atTime` / `st_who`, see `ir/plan/value-object-columns.ts`), so the write fans out over
      // the leaves the same derivation the read route nests back.  The domain
      // value is bound once rather than re-rendered per leaf.
      if (voFields && step.type && isFlattenedValueObject(step.type, voFields)) {
        const tmp = `__${field}`;
        return [
          `  const ${tmp} = ${rendered};`,
          ...voLeafValues(field, step.type, voFields, tmp).map(
            (l) => `  state.${l.prop} = ${l.value};`,
          ),
        ].join("\n");
      }
      return `  state.${field} = ${toColumn(step.type, rendered)};`;
    }
    case "let":
      // `let`-names may collide with a JS reserved word; escape consistently
      // with the matching `refKind: "let"` use sites in `renderRef`.
      return `  const ${N.binding(step.name)} = ${renderTsExpr(step.expr, ctx)};`;
    case "accumulate":
      return `  state.${step.field} = ${accumulate(step.type, step.field, step.op, renderTsExpr(step.value, ctx))};`;
    case "append":
      return `  state.${step.field} = [...(state.${step.field} ?? []), ${toColumn(step.elementType, renderTsExpr(step.value, ctx))}];`;
    case "remove-all":
      return `  state.${step.field} = (state.${step.field} ?? []).filter((__e) => __e !== ${toColumn(step.elementType, renderTsExpr(step.value, ctx))});`;
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
}

/** The leaf columns of a flattened value-object `field` read off the bound
 *  domain value `tmp`, each in its column representation — what a fold write
 *  and a fresh row's seed both store, so the two can never flatten apart. */
function voLeafValues(
  field: string,
  type: TypeIR,
  voFields: EnrichedBoundedContextIR,
  tmp: string,
): { prop: string; value: string }[] {
  return voLeaves(field, type, voFields).map((l) => {
    // A leaf under an OPTIONAL ancestor hops with `?.` the whole way (an
    // absent ancestor makes every descendant absent, not just the first);
    // a leaf that is merely optional itself sits on a present object and
    // reads with a plain `.`.
    const read = `${tmp}${l.path.map((seg) => (l.viaOptional ? `?.${seg}` : `.${seg}`)).join("")}`;
    const stored = toColumn(l.type, read);
    // The null guard is only needed when the column conversion would run on
    // an absent value — `toColumn`'s money arm is `(v).toString()`, which
    // throws.  A leaf stored as-is needs no guard.
    const value = l.nullable && stored !== read ? `${read} == null ? null : ${stored}` : stored;
    return { prop: l.prop, value };
  });
}

/** The read-model COLUMN representation of a folded domain value.
 *
 *  A projection state field is a real column and takes the same shape the
 *  aggregate save projection writes (`repository-save-builder.ts`): drizzle
 *  maps `money` to `numeric(19,4)` and `decimal` to `numeric`, and BOTH infer
 *  as `string`, while the domain/event value is a decimal.js `Decimal` (money)
 *  or a `number` (decimal).  The fold used to assign the domain value straight
 *  to the column — TS2322, a generated project that does not compile, on any
 *  projection carrying a money column.  Every other type stores as-is and
 *  renders byte-identically. */
function toColumn(t: TypeIR | undefined, value: string): string {
  const p = unwrapOptional(t);
  if (p?.kind !== "primitive") return value;
  if (p.name === "money") return numericEncode(TS_NUMERIC, "money", "repo-write", `(${value})`);
  if (p.name === "decimal") return `String(${value})`;
  return value;
}

/** `state.<field> <op>= <value>`, in the column's own representation.  The
 *  column is nullable and a row written before its column was seeded holds
 *  null, so the running total coalesces first.  Money accumulates through decimal.js, never through `+` on the
 *  stored string. */
function accumulate(t: TypeIR | undefined, field: string, op: "+" | "-", value: string): string {
  const p = unwrapOptional(t);
  const cur = `state.${field}`;
  if (p?.kind === "primitive" && p.name === "money") {
    const verb = op === "+" ? "plus" : "minus";
    return numericEncode(
      TS_NUMERIC,
      "money",
      "repo-write",
      `new ${TS.Decimal}(${cur} ?? 0).${verb}(${value})`,
    );
  }
  if (p?.kind === "primitive" && p.name === "decimal") {
    return `String(Number(${cur} ?? 0) ${op} ${value})`;
  }
  return `(${cur} ?? 0) ${op} ${value}`;
}

function unwrapOptional(t: TypeIR | undefined): TypeIR | undefined {
  return t?.kind === "optional" ? t.inner : t;
}

/** The written column of a fold assignment target (`this`-rooted path). */
function _lastSegment(target: { segments: string[] }): string {
  return target.segments[target.segments.length - 1] ?? "";
}

/** The dispatcher decorator: route each dispatched event to every matching
 *  projection fold, then delegate to the inner dispatcher (workflow saga /
 *  realtime / noop).  Composes without touching the workflow dispatcher. */
function emitProjectionTee(
  projections: ProjectionIR[],
  foldHandlers: (p: ProjectionIR) => ProjectionOnIR[],
  usingMikro = false,
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  consumed = false,
  noticed: ReadonlySet<string> = new Set(),
): string[] {
  const relayed = delivery.size > 0;
  // event type → the fold calls it triggers.  One case per declared handler:
  // the tee and the fold-function emission above read the SAME list, so a case
  // can never name a symbol the module does not declare.
  const byEvent = new Map<string, string[]>();
  for (const p of projections) {
    for (const h of foldHandlers(p)) {
      const fn = `fold${h.event}Into${N.type(p.name)}`;
      // A relayed delivery row names the one fold it is for: that fold runs
      // and its failure fails the row, which the relay retries and parks.
      const dest = (delivery.get(h.event) ?? []).find(
        (r) => r.subscription?.projection === p.name && r.subscription.param === h.param,
      )?.destination;
      // A fold runs after the command committed and is isolated per handler
      // (D-PROJECTION-FOLD-AFTER-COMMIT): its failure is logged `reactor_failed` and never
      // reaches the command or the folds and reactors after it.
      const isolated = [
        `try {`,
        `            await ${fn}(db, event as Events.${h.event});`,
        `          } catch (err) {`,
        `            const event_id = (event as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? ${TS.randomUUID}();`,
        `            ${renderHonoStoreLogCall("reactorFailed", `handler: "${fn}", event_type: event.type, event_id, error: err instanceof Error ? err.message : String(err)`).replace(/^requestLog\(\)/, `${TS.requestLog}()`)}`,
        ...(consumed ? [`            __failure ??= { err };`] : []),
        `          }`,
      ].join("\n");
      const call = !relayed
        ? isolated
        : dest === undefined
          ? `if (__destination === undefined) {\n            ${isolated.replace(/\n/g, "\n  ")}\n          }`
          : `if (__destination === ${JSON.stringify(dest)}) {\n            await ${fn}(db, event as Events.${h.event});\n          } else if (__destination === undefined) {\n            ${isolated.replace(/\n/g, "\n  ")}\n          }`;
      const calls = byEvent.get(h.event) ?? [];
      // The notice goes out after the fold's row is committed.
      calls.push(
        noticed.has(p.name)
          ? call.replaceAll(
              `await ${fn}(db, event as Events.${h.event});`,
              `${ref(tsNamed(NODE_MODULES.realtime, "publishNotice"))}("${noticeType(p.name)}", await ${fn}(db, event as Events.${h.event}));`,
            )
          : call,
      );
      byEvent.set(h.event, calls);
    }
  }
  // No fold handler at all in this deployable: the tee has nothing to route, so
  // it is the identity decorator.  Emitted rather than skipped because `createApp`
  // imports it unconditionally; `_db` keeps the generated-project Biome gate
  // (`noUnusedFunctionParameters: error`) quiet without changing the signature.
  if (byEvent.size === 0) {
    return [
      `export function projectionTee(`,
      `  _db: ${projDbType(usingMikro)},`,
      `  inner: ${TT.DomainEventDispatcher},`,
      ...(consumed ? [`  _opts: { propagateFailures?: boolean } = {},`] : []),
      `): ${TT.DomainEventDispatcher} {`,
      `  return inner;`,
      `}`,
    ];
  }
  const out = [
    `export function projectionTee(`,
    `  db: ${projDbType(usingMikro)},`,
    `  inner: ${TT.DomainEventDispatcher},`,
    ...(consumed ? [`  opts: { propagateFailures?: boolean } = {},`] : []),
    `): ${TT.DomainEventDispatcher} {`,
    `  return {`,
    `    async dispatch(event: Events.DomainEvent): Promise<void> {`,
    ...(consumed ? [`      let __failure: { err: unknown } | undefined;`] : []),
    ...(relayed
      ? [
          `      const __destination = (event as { ${DELIVERY_ENVELOPE.destinationKey}?: string }).${DELIVERY_ENVELOPE.destinationKey};`,
        ]
      : []),
    `      switch (event.type) {`,
  ];
  for (const [eventType, calls] of byEvent) {
    out.push(`        case ${JSON.stringify(eventType)}:`);
    for (const c of calls) out.push(`          ${c}`);
    out.push(`          break;`);
  }
  out.push(`      }`);
  out.push(`      await inner.dispatch(event);`);
  // Last, so one failing fold starves neither its siblings nor the reactors.
  if (consumed) {
    out.push(`      if (opts.propagateFailures && __failure) throw __failure.err;`);
  }
  out.push(`    },`);
  out.push(`  };`);
  out.push(`}`);
  return out;
}

/** The `requires` gate lines for one folded projection's read route: bind the
 *  request principal (only when the predicate reads it) then 403 before the
 *  query — the same contract the query-time projection routes emit, and the
 *  reason a folded projection may now carry a gate at all. */
function gateLines(p: ProjectionIR, pad: string): string[] {
  const gate = ladderPredicates(projectionLadder(p))[0];
  if (!gate) return [];
  const out: string[] = [];
  if (exprUsesCurrentUser(gate)) {
    out.push(
      `${pad}const currentUser = (httpCtx as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User }).get("currentUser");`,
    );
  }
  out.push(
    `${pad}if (!(${renderTsExpr(gate)})) throw new ${TS.ForbiddenError}(${JSON.stringify(
      `Forbidden: projection ${p.name}`,
    )});`,
  );
  return out;
}

/** The folded read bodies, shared by the read routes below and a query
 *  handler's `P.all()` / `P.get(k)`: every row and one row by key, each under
 *  the fold's read scope, and the row's wire object. */
function emitProjectionReaders(
  p: ProjectionIR,
  usingMikro: boolean,
  ctx: EnrichedBoundedContextIR,
  database?: string,
  operatingScope = false,
): string[] {
  const table = `schema.${N.stem(plural(p.name))}`;
  const rowClass = mikroProjectionRowClass(p);
  const corr = p.correlationField;
  const instants = rawInstantFields(p.wireShape);
  const decimals = rawDecimalFields(p.wireShape);
  const tenancy = foldTenancyFor(p);
  const rungs = foldReadRungs(p.name, ctx);
  const mikroScope = mikroFoldScope(tenancy, rungs, operatingScope);
  const drizzleScope = drizzleFoldScope(tenancy, table, rungs, operatingScope);
  const nest = needsWireProjection(p.wireShape, ctx) || tenancy !== undefined;
  const db = projDbType(usingMikro);
  const stored = usingMikro ? rowClass : `typeof ${table}.$inferSelect`;
  // A handler body reads a field the row always holds as its declared,
  // non-null type, though the column stays nullable.  A value-object field
  // has no column of its own name (its leaves are the columns), so the
  // row view narrows only the fields stored as one column.
  const required = p.stateFields
    .filter((f) => foldRowHoldsValue(f) && !isFlattenedValueObject(f.type, ctx))
    .map((f) => JSON.stringify(f.name));
  const rowType = `${N.type(p.name)}Row`;
  const rowAlias =
    required.length === 0
      ? `export type ${rowType} = ${stored};`
      : `export type ${rowType} = Omit<${stored}, ${required.join(" | ")}> & { [K in ${required.join(" | ")}]: NonNullable<${stored}[K]> };`;
  const all = usingMikro
    ? `  return (await db.fork().find(${rowClass}, {${mikroScope.length > 0 ? ` ${mikroScope.join(", ")} ` : ""}})) as ${N.type(p.name)}Row[];`
    : drizzleScope
      ? `  return (await db.select().from(${table}).where(${drizzleScope})) as ${N.type(p.name)}Row[];`
      : `  return (await db.select().from(${table})) as ${N.type(p.name)}Row[];`;
  const one = usingMikro
    ? [
        `  return ((await db.fork().findOne(${rowClass}, { ${[`${corr}: key`, ...mikroScope].join(", ")} })) ?? undefined) as ${N.type(p.name)}Row | undefined;`,
      ]
    : [
        `  const rows = await db.select().from(${table}).where(${
          drizzleScope
            ? `${TS.and}(${TS.eq}(${table}.${corr}, key), ${drizzleScope})`
            : `${TS.eq}(${table}.${corr}, key)`
        }).limit(1);`,
        `  return rows[0] as ${N.type(p.name)}Row | undefined;`,
      ];
  // On a deployable with several databases a reader takes its handle through
  // `onDatabase` before it reads.
  const param = database === undefined ? "db" : "__given";
  const swap = database === undefined ? [] : [`  const db = ${ownHandle(database, "__given")};`];
  const masks = projectionRowMasks(p);
  // A masked row is copied before it is redacted, never nulled in place.
  const wire = nest
    ? rawRowWireObject("row", p.wireShape ?? [], ctx)
    : masks.length > 0 && instants.length === 0 && decimals.length === 0
      ? "{ ...row }"
      : rawRowWireExpr("row", instants, decimals);
  return [
    rowAlias,
    "",
    `export async function ${projectionRowsReaderName(p)}(${param}: ${db}): Promise<${rowType}[]> {`,
    ...swap,
    all,
    "}",
    "",
    `export async function ${projectionRowReaderName(p)}(${param}: ${db}, key: string): Promise<${rowType} | undefined> {`,
    ...swap,
    ...one,
    "}",
    "",
    `export function ${projectionWireName(p)}(row: ${rowType}): unknown {`,
    ...(masks.length === 0
      ? [`  return ${wire};`]
      : [
          // The one place a row leaves by (the read routes and every handler
          // answer through this): a masked column is null unless the caller
          // satisfies its predicate.
          `  const currentUser = ${TS.requireCurrentUser}();`,
          `  const wire: Record<string, unknown> = ${wire};`,
          ...masks.map(
            (m) =>
              `  if (!(${renderTsExpr(m.pred, { thisName: "this", principalExpr: "currentUser" })})) wire.${m.name} = null;`,
          ),
          "  return wire;",
        ]),
    "}",
    "",
  ];
}

/** `read<P>Rows` — every row of a folded projection, under its read scope. */
export function projectionRowsReaderName(p: { name: string }): string {
  return `read${N.type(p.name)}Rows`;
}

/** `read<P>Row` — one row by its key, `undefined` when absent. */
export function projectionRowReaderName(p: { name: string }): string {
  return `read${N.type(p.name)}Row`;
}

/** `<p>Wire` — a row as the projection's wire object. */
export function projectionWireName(p: { name: string }): string {
  return `${N.stem(p.name)}Wire`;
}

/** The read routes — GET /<snake> (list) + /<snake>/{key} (by correlation id).
 *  Mounted under `/api/projections` by createApp. */
function emitProjectionRoutes(
  projections: ProjectionIR[],
  usingMikro: boolean,
  ctx: EnrichedBoundedContextIR,
  databaseOf: (p: ProjectionIR) => string | undefined = () => undefined,
  operatingScope = false,
): string[] {
  const forbiddenStatus = wireStatus("forbidden", ctx.structuralErrorStatuses);
  // RS-27: a projection row read by its correlation KEY is a by-id read, so its
  // absence is the domain `NotFound` rung and follows a `httpStatus NotFound ->
  // <code>` override — declaration and `onError` arm off the same resolved value.
  const notFoundStatus = wireStatus("not-found", ctx.structuralErrorStatuses);
  const anyGate = projections.some((p) => ladderPredicates(projectionLadder(p)).length > 0);
  const out = [
    ...projections.flatMap((p) =>
      emitProjectionReaders(p, usingMikro, ctx, databaseOf(p), operatingScope),
    ),
    `export function projectionsRoutes(db: ${projDbType(usingMikro)}): ${TS.OpenAPIHono} {`,
    `  const app = new ${TS.OpenAPIHono}();`,
    "",
  ];
  for (const p of projections) {
    const T = N.type(p.name);
    const slug = snake(p.name);
    const statuses = projectionRouteStatuses(p, ctx);
    const gated = statuses.list.length > 0;
    // A row needs the wire step (`<p>Wire`) when it carries a `datetime` (a JS
    // `Date` canonicalised on the way out), a flattened value object, or a
    // scoped fold's tenant columns; otherwise the rows go out as they are.
    const instants = rawInstantFields(p.wireShape);
    const nest = needsWireProjection(p.wireShape, ctx) || foldTenancyFor(p) !== undefined;
    const problemLine = (status: number): string =>
      `        ${status}: { description: ${JSON.stringify(reasonPhrase(status))}, content: { "application/problem+json": { schema: ${TS.ProblemDetails} } } },`;
    // A read is mounted only where the deployable serves it
    // (`servesDerivedRoute`): an api covers the context and no explicit route
    // owns the slot.
    const base = `${API_BASE_PATH}/projections/${slug}`;
    // List.
    const listAt = out.length;
    out.push(`  app.openapi(`);
    out.push(`    createRoute({`);
    out.push(`      method: "get",`);
    out.push(`      path: "/${slug}",`);
    out.push(`      tags: ["projections"],`);
    out.push(`      operationId: "${camelId(opProjectionList(T))}",`);
    // Single-line when ungated — the shape this route has always had, so an
    // ungated projection stays byte-identical.
    if (gated) {
      out.push(`      responses: {`);
      out.push(
        `        200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.listResponse(p.name)} } } },`,
      );
      out.push(...statuses.list.map(problemLine));
      out.push(`      },`);
    } else {
      out.push(
        `      responses: { 200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.listResponse(p.name)} } } } },`,
      );
    }
    out.push(`    }),`);
    out.push(`    async (httpCtx) => {`);
    out.push(...gateLines(p, "      "));
    out.push(`      const rows = await ${projectionRowsReaderName(p)}(db);`);
    // RS-4 — the rows go out RAW (no repository `toWire` on this path), so a
    // `datetime` column would reach `JSON.stringify` as a `Date` and serialise
    // through `toJSON`'s padded `.000` fraction.  A datetime-free projection
    // keeps the verbatim `rows` expression.
    const rowsExpr =
      nest ||
      instants.length > 0 ||
      rawDecimalFields(p.wireShape).length > 0 ||
      projectionRowMasks(p).length > 0
        ? `rows.map(${projectionWireName(p)})`
        : "rows";
    out.push(
      `      return httpCtx.json(${rowsExpr} as unknown as z.infer<typeof ${SCHEMA_NAMES.listResponse(p.name)}>, 200);`,
    );
    out.push(`    },`);
    out.push(`  );`);
    if (!servesDerivedRoute(ctx, "get", base)) out.splice(listAt);
    // By key.
    const byKeyAt = out.length;
    out.push(`  app.openapi(`);
    out.push(`    createRoute({`);
    out.push(`      method: "get",`);
    out.push(`      path: "/${slug}/{key}",`);
    out.push(`      tags: ["projections"],`);
    out.push(`      operationId: "${camelId(opProjectionGet(T))}",`);
    out.push(`      request: { params: z.object({ key: z.string() }) },`);
    out.push(`      responses: {`);
    out.push(
      `        200: { description: "OK", content: { "application/json": { schema: ${T}Response } } },`,
    );
    out.push(...statuses.byKey.map(problemLine));
    out.push(`      },`);
    out.push(`    }),`);
    out.push(`    async (httpCtx) => {`);
    out.push(`      const { key } = httpCtx.req.valid("param");`);
    // The gate precedes the read: a caller who fails it must not learn whether
    // the key exists.
    out.push(...gateLines(p, "      "));
    out.push(`      const row = await ${projectionRowReaderName(p)}(db, key);`);
    // RS-27 extends here — a projection row read by its correlation KEY is a
    // by-id read.
    out.push(`      if (!row) ${tsNotFoundThrow(T, "key")}`);
    out.push(
      `      return httpCtx.json(${projectionWireName(p)}(row) as unknown as z.infer<typeof ${T}Response>, 200);`,
    );
    out.push(`    },`);
    out.push(`  );`);
    if (!servesDerivedRoute(ctx, "get", `${base}/{key}`)) out.splice(byKeyAt);
    out.push("");
  }
  // The router's own error handler.  This sub-app had NONE, which is why the
  // by-key miss above answered `500 Internal Server Error` in `text/plain`:
  // `AggregateNotFoundError` escaped the sub-router, and `app.route()` runs a
  // mounted handler under the SUB-app's error handler — hono's default, not the
  // parent's problem+json one.  Every other emitted router carries this block;
  // this one was serving a 404 as a 500 on node alone (java/python/dotnet/elixir
  // all answer 404), and adding the 403 arm meant adding the handler regardless.
  out.push(`  app.onError((err, c) => {`);
  out.push(`    const trace_id = c.get("requestId") ?? "";`);
  out.push(
    `    const problem = (status: ${[...new Set(anyGate ? [forbiddenStatus, notFoundStatus, wireStatus("internal")] : [notFoundStatus, wireStatus("internal")])].sort((a, b) => a - b).join(" | ")}, title: string, detail: string, code: string, params?: Record<string, unknown>) => c.body(JSON.stringify({ type: "about:blank", title, status, detail, instance: c.req.path, code, ...problemParams(code, c.req.path, params) }), status, { "content-type": "application/problem+json", "x-request-id": trace_id });`,
  );
  if (anyGate) {
    // Ruling D4 (#20): the gate's source text goes to the `forbidden` log line;
    // the body carries `err.detail` (the constant `Forbidden`, never the gate source).
    out.push(
      `    if (err instanceof ${TS.ForbiddenError}) { ${renderHonoLogCall(
        "forbidden",
        `message: err.message, status: ${forbiddenStatus}`,
      )} return problem(${forbiddenStatus}, ${JSON.stringify(wireTitle("forbidden", ctx.structuralErrorStatuses))}, err.detail, ${JSON.stringify(wireCode("forbidden"))}); }`,
    );
  }
  out.push(
    `    if (err instanceof ${TS.AggregateNotFoundError}) return problem(${notFoundStatus}, ${JSON.stringify(
      wireTitle("not-found", ctx.structuralErrorStatuses),
    )}, err.message, ${JSON.stringify(wireCode("not-found"))});`,
  );
  // Same tail as the query-projection router: an unexpected fault is logged and
  // answered as problem+json, never as hono's text/plain default.
  out.push(`    console.error(err);`);
  out.push(
    `    return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: trace_id });`,
  );
  out.push(`  });`);
  out.push("");
  out.push(`  return app;`);
  out.push(`}`);
  return out;
}

/** `http/inbox-purge.ts`: the consumer inbox's retention purge, started at
 *  boot wherever the deployable carries the inbox.  It deletes claims older
 *  than the outbox's retention window. */
export function buildInboxPurgeFile(usingMikro: boolean, tables: SystemTables): string {
  const del = usingMikro
    ? `db.fork().getConnection().execute(${JSON.stringify(inboxPurgeSql("?", tables))}, [cutoff])`
    : `db.execute(${TS.sql}\`${inboxPurgeSql("${cutoff}", tables)}\`)`;
  const imports = usingMikro
    ? []
    : [
        'import type { NodePgDatabase } from "drizzle-orm/node-postgres";',
        `import type * as schema from "${barrel("schema")}";`,
      ];
  return (
    [
      "// Auto-generated.",
      ...imports,
      "",
      `export function startInboxPurge(db: ${projDbType(usingMikro)}): () => void {`,
      `  const days = Number(process.env.${OUTBOX_RETENTION_ENV});`,
      `  const retentionMs = (Number.isFinite(days) && days > 0 ? days : ${OUTBOX_RETENTION_DEFAULT_DAYS}) * 86_400_000;`,
      `  const purge = (): void => {`,
      `    const cutoff = new Date(Date.now() - retentionMs);`,
      `    ${del}.catch((err: unknown) => {`,
      `      ${TS.baseLogger}.warn({ event: "outbox_relay_error", error: err instanceof Error ? err.message : String(err) });`,
      `    });`,
      `  };`,
      `  // A start prunes at once, so a restart never waits a whole interval.`,
      `  purge();`,
      `  const timer = setInterval(purge, ${OUTBOX_PURGE_INTERVAL_SECONDS * 1000});`,
      `  timer.unref();`,
      `  return () => clearInterval(timer);`,
      `}`,
    ].join("\n") + "\n"
  );
}
