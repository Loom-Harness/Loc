import { ref } from "../../../generator/_imports/symbol.js";
import { tsDeclSlot, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { numericEncode } from "../../../generator/_numeric/target.js";
import { renderHonoLogCall, renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import {
  camelId,
  DOMAIN_NAMES,
  opProjectionGet,
  opProjectionList,
  SCHEMA_NAMES,
} from "../../../generator/_symbols/plan.js";
import { databaseArmLines } from "../../../generator/typescript/database-arms.js";
import { storedWire } from "../../../generator/typescript/instance-wire.js";
import { barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { PAGE_PARAMS, wirePageCall } from "../../../generator/typescript/list-page.js";
import { TS_NUMERIC } from "../../../generator/typescript/numeric-codec.js";
import { STORE_WORK } from "../../../generator/typescript/open-repository.js";
import {
  recordedAnswer,
  recordsState,
  servedArg,
  servedParam,
  servedStateLines,
} from "../../../generator/typescript/read-record.js";
import type { TsRenderContext } from "../../../generator/typescript/render-expr.js";
import { renderModuleExpr } from "../../../generator/typescript/render-module-expr.js";
import { hydrateValueObjectColumns } from "../../../generator/typescript/repository-find-hydrate.js";
import { T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import { tsNotFoundThrow } from "../../../generator/typescript/wire-policy-ts.js";
import { foldTenancyFor } from "../../../ir/enrich/fold-tenancy.js";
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
  foldRowSeeds,
  foldSteps,
  foldsDedupe,
} from "../../../ir/plan/index.js";
import { projectionRowMasks } from "../../../ir/plan/mask-points.js";
import { projectionRouteStatuses } from "../../../ir/plan/read-route-status.js";
import { isFlattenedValueObject, voLeaves } from "../../../ir/plan/value-object-columns.js";
import type {
  EnrichedBoundedContextIR,
  ProjectionIR,
  ProjectionOnIR,
  SystemIR,
  TypeIR,
  WireField,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, isMaterializedProjection } from "../../../ir/types/loom-ir.js";
import { wireMaskable } from "../../../ir/util/mask-of.js";
import { declarerIn } from "../../../ir/util/merge-contexts.js";
import { pagedListReads } from "../../../ir/util/paged-run.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import {
  reasonPhrase,
  wireCode,
  wireFixedDetail,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { snake } from "../../../util/naming.js";
import { noticeType } from "../../../util/read-model-notice.js";
import { WORK } from "./body-frame.js";
import {
  foldIntoProjectionStore,
  openProjectionStore,
  storedProjectionRow,
} from "./projection-store-builder.js";
import { responseKeyZod, zodForResponse } from "./routes-builder.js";
import { enumSchemaDecls, valueObjectSchemaDecls } from "./wire-schema-decls.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// Hono projection emission (projection.md) — `http/projections.ts`.
//
// A projection is the passive read-half of an event-sourced workflow, so this
// mirrors the workflow saga runtime (`workflow-builder.ts`) with the command
// side removed:
//   - one FOLD handler per (projection, event): the row's key, the row it
//     starts from and the assignments against a `state` object, handed to the
//     store, which loads or starts the row and saves it.  Every handler
//     allocates (a projection has no route-or-drop split — the first event for
//     a key creates the row).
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

/** Emit `host/projections.ts` for a context that declares ≥1 projection, and
 *  the serializers of the rows it answers, `host/projections.wire.ts`.  Null
 *  when it declares none.
 *
 *  The rows are the store's (`projection-store-builder.ts`): a fold here works
 *  out the key, the starting row and the assignments, and a route the gate and
 *  the wire shape. */
export function buildProjectionsFile(
  ctx: EnrichedBoundedContextIR,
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
  /** The deployable runs a broker consumer (`channelPlan(...).runsBrokerConsumer`),
   *  which must see a fold's failure to retry and park the message. */
  consumed = false,
  /** Projections whose completion notice a ui listens to (`readModelNotices`):
   *  their folds answer the row they wrote and the tee announces it. */
  noticed: ReadonlySet<string> = new Set(),
): { routes: string; wires: string } | null {
  // FOLDED (materialized) projections only — the event-folded read model with a
  // physical row table + by-key routes.  Query-time projections
  // (read-path-architecture.md rev.13) have no folds / table and are emitted by
  // `buildQueryProjectionsFile` (http/query-projections.ts) instead.
  const folded = ctx.projections.filter(isMaterializedProjection);
  if (folded.length === 0) return null;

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
    for (const h of hs) {
      const key = dedupe ? foldConsumerKey(sys, ctx, p.name, h.event) : undefined;
      body.push(...emitFoldHandler(p, h, ctx, key, noticed.has(p.name)), "");
    }
  }
  body.push(...emitProjectionTee(folded, foldHandlers, delivery, consumed, noticed), "");
  body.push(...emitProjectionRoutes(folded, ctx));
  const enums = enumPool(ctx);
  const valueObjects = valueObjectPool(ctx);
  return {
    routes: `${[
      "// Auto-generated.",
      'import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";',
      tsImportSlot(NODE_MODULES.realtime),
      tsImportSlot(barrel("events"), {
        order: ["DomainEventDispatcher"],
        exclusive: true,
        inlineType: true,
      }),
      tsImportSlot(barrel("events")),
      tsImportSlot(NODE_MODULES.errors),
      `import { ProblemDetails, problemParams } from "${NODE_MODULES.problemDetails}";`,
      tsImportSlot("decimal.js"),
      tsImportSlot(barrel("value-objects"), {
        order: [...enums, ...valueObjects].map((t) => t.name),
      }),
      "",
      tsDeclSlot(enumSchemaDecls(enums), [""]),
      tsDeclSlot(valueObjectSchemaDecls(valueObjects), [""]),
      ...body,
    ].join("\n")}\n`,
    wires: [
      "// Auto-generated.  Do not edit by hand.",
      "",
      ...folded.flatMap((p) => [...rowSerializer(p, ctx), ""]),
    ].join("\n"),
  };
}

/** Whether the api may answer `f` as `null`: it is optional, or a mask hides it
 *  from some callers. */
const mayBeNull = (f: WireField): boolean =>
  f.optional || f.type.kind === "optional" || wireMaskable(f);

/** The response DTO (one row) + its list carrier, over the projection's wire
 *  shape — the correlation field as an id string, then the state properties. */
function emitResponseSchemas(p: ProjectionIR): string[] {
  const T = N.type(p.name);
  const out = [`export const ${projectionRowSchemaName(p)} = z.object({`];
  for (const f of p.wireShape ?? []) {
    if (f.source === "id") out.push(`  ${f.name}: ${responseKeyZod(f.type)},`);
    else out.push(`  ${f.name}: ${zodForResponse(f.type, mayBeNull(f))},`);
  }
  out.push(`}).openapi("${T}Response");`);
  out.push(
    `const ${SCHEMA_NAMES.listResponse(p.name)} = z.array(${T}Response).openapi("${SCHEMA_NAMES.listResponse(p.name)}");`,
  );
  return out;
}

/** One fold handler: the event's key, the row it starts from and the assignment
 *  folds against `state` (this-props render as `state.<field>`).  Loading,
 *  claiming the delivery and saving are the store's (`foldInto<P>`). */
function emitFoldHandler(
  p: ProjectionIR,
  h: ProjectionOnIR,
  ctxDecls: EnrichedBoundedContextIR,
  /** The fold's consumer-inbox key (`foldConsumerKey`) when it claims durably
   *  delivered events; absent, it claims nothing. */
  consumerKey?: string,
  /** The fold answers the row it wrote, for the completion notice. */
  announced = false,
): string[] {
  const T = N.type(p.name);
  // Key: the `by <expr>` extractor, else the event field name-matching the key.
  const orderKey = projectionOrderKey(p, h);
  const keyExpr =
    orderKey?.kind === "expr"
      ? renderModuleExpr(orderKey.expr, { thisName: "state" })
      : `${N.binding(h.param)}.${p.correlationField}`;
  // A tenant-scoped fold (`fold-tenancy.ts`) folds into the row of the tenant its
  // reaction works in, the one the event was raised in.  An event with none (raised
  // outside any principal) has no tenant's row to fold into.
  const scoped = foldTenancyFor(p) !== undefined;
  // A value-object default is bound once and spread over its leaf columns,
  // exactly as a fold write of the same field stores it.
  const seeds = foldRowSeeds(p).map((sd) => {
    if (sd.kind === "default" && isFlattenedValueObject(sd.field.type, ctxDecls)) {
      const tmp = `__seed_${sd.field.name}`;
      return {
        pre: [`  const ${tmp} = ${renderModuleExpr(sd.expr, { thisName: "state" })};`],
        entries: voLeafValues(sd.field.name, sd.field.type, ctxDecls, tmp).map(
          (l) => `${l.prop}: ${l.value}`,
        ),
      };
    }
    return { pre: [] as string[], entries: [`${sd.field.name}: ${tsRowSeed(sd)}`] };
  });
  const seed = seeds.flatMap((sd) => sd.entries).join(", ");
  const event =
    consumerKey === undefined
      ? ""
      : `{ consumer: ${JSON.stringify(consumerKey)}, id: (${N.binding(h.param)} as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} }, `;
  return [
    `export async function fold${h.event}Into${T}(`,
    `  ${WORK}: ${STORE_WORK},`,
    `  ${N.binding(h.param)}: ${TT.Events}.${h.event},`,
    announced ? `): Promise<{ key: string; tenant?: string } | undefined> {` : `): Promise<void> {`,
    ...(scoped
      ? [
          `  const __tenant = ${WORK}.caller.tenant;`,
          `  if (__tenant == null) return${announced ? " undefined" : ""};`,
        ]
      : []),
    ...seeds.flatMap((sd) => sd.pre),
    ...(announced ? [`  const __key = ${keyExpr};`] : []),
    `  ${announced ? "const __saved = " : ""}await ${foldIntoProjectionStore(p)}${announced ? "__key" : keyExpr}, ${event}{${seed === "" ? "" : ` ${seed} `}}, (state) => {`,
    ...foldSteps(p, h).map(
      (step) => `  ${renderFoldStep(step, foldContext(p, ctxDecls), ctxDecls)}`,
    ),
    `  });`,
    // A redelivered event saves nothing, so it announces nothing.
    ...(announced
      ? [
          `  return __saved ? { key: String(__key)${scoped ? ", tenant: __tenant" : ""} } : undefined;`,
        ]
      : []),
    `}`,
  ];
}

/** A fresh row's starting value for one column, in the column's stored
 *  representation (decimal and money columns hold strings). */
function tsRowSeed(sd: FoldRowSeed): string {
  if (sd.kind === "default") {
    return toColumn(sd.field.type, renderModuleExpr(sd.expr, { thisName: "state" }));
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
 *  domain value, decoded from the column representation `toColumn` stores.  An
 *  optional one is decoded again at every read, so `tsc` cannot carry the model's null
 *  test (`home != null && home.street …`) from one read to the next: the validator has
 *  checked it, and `!` says so. */
function foldContext(p: ProjectionIR, decls?: EnrichedBoundedContextIR): TsRenderContext {
  const types = new Map(p.stateFields.map((f) => [f.name, f.type] as const));
  return {
    thisName: "state",
    propExpr: (name) => {
      const t = types.get(name);
      // A value object is its leaf columns: the row has no prop of its name.
      if (t && decls && isFlattenedValueObject(t, decls))
        return `${hydrateValueObjectColumns(name, t, "state", decls)}${t.kind === "optional" ? "!" : ""}`;
      const prim = unwrapOptional(t);
      if (
        prim?.kind === "array" &&
        prim.element.kind === "primitive" &&
        (prim.element.name === "money" || prim.element.name === "decimal")
      ) {
        const element = numericEncode(TS_NUMERIC, prim.element.name, "repo-read", "__v");
        return `(state.${name} ?? []).map((__v) => ${element})`;
      }
      if (prim?.kind !== "primitive" || (prim.name !== "money" && prim.name !== "decimal"))
        return undefined;
      const column = `state.${name}`;
      const value = numericEncode(TS_NUMERIC, prim.name, "repo-read", `${column} ?? 0`);
      return t?.kind === "optional" ? `(${column} == null ? null : ${value})!` : value;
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
      const rendered = renderModuleExpr(step.value, ctx);
      // A VALUE-OBJECT field is not one column — the row holds one prop per leaf
      // (`stAtTime` / `stWho`, see `ir/plan/value-object-columns.ts`), so the write fans out over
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
      const stored = toColumn(step.type, "__value");
      // An absent value of an optional field is stored as `null`; only a
      // present one has a column text.
      if (step.type?.kind === "optional" && stored !== "__value") {
        return [
          "  {",
          `    const __value = ${rendered};`,
          `    state.${field} = __value == null ? null : ${stored};`,
          "  }",
        ].join("\n");
      }
      return `  state.${field} = ${toColumn(step.type, rendered)};`;
    }
    case "let":
      // `let`-names may collide with a JS reserved word; escape consistently
      // with the matching `refKind: "let"` use sites in `renderRef`.
      return `  const ${N.binding(step.name)} = ${renderModuleExpr(step.expr, ctx)};`;
    case "accumulate":
      return `  state.${step.field} = ${accumulate(step.type, step.field, step.op, renderModuleExpr(step.value, ctx))};`;
    case "append":
      return `  state.${step.field} = [...(state.${step.field} ?? []), ${toColumn(step.elementType, renderModuleExpr(step.value, ctx))}];`;
    case "remove-all":
      return `  state.${step.field} = (state.${step.field} ?? []).filter((__e) => __e !== ${toColumn(step.elementType, renderModuleExpr(step.value, ctx))});`;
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
    // An absent value is stored as `null`, never `undefined`: both ORMs leave an
    // `undefined` column out of the upsert, so the row would keep the old one.
    // The conversion runs on a present value only (`(v).toString()` throws).
    const value =
      stored !== read
        ? l.nullable
          ? `${read} == null ? null : ${stored}`
          : stored
        : l.viaOptional
          ? `${read} ?? null`
          : stored;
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
  // An absent optional stays absent; a list converts element by element.
  if (value === "null") return value;
  if (t?.kind === "optional") {
    const stored = toColumn(t.inner, value);
    return stored === value ? value : `${value} == null ? null : ${stored}`;
  }
  if (t?.kind === "array") {
    const element = toColumn(t.element, "__v");
    return element === "__v" ? value : `(${value}).map((__v) => ${element})`;
  }
  const p = t;
  if (p?.kind !== "primitive") return value;
  if (p.name === "money") return numericEncode(TS_NUMERIC, "money", "repo-write", value);
  if (p.name === "decimal") return numericEncode(TS_NUMERIC, "decimal", "repo-write", value);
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
    return numericEncode(TS_NUMERIC, "decimal", "repo-write", `Number(${cur} ?? 0) ${op} ${value}`);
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
  delivery: ReadonlyMap<string, readonly DeliveryRow[]> = new Map(),
  consumed = false,
  noticed: ReadonlySet<string> = new Set(),
): string[] {
  const relayed = delivery.size > 0;
  const reacting = ref(tsNamed(NODE_MODULES.reactions, "reacting"));
  // event type → the fold calls it triggers.  One case per declared handler:
  // the tee and the fold-function emission above read the SAME list, so a case
  // can never name a symbol the module does not declare.
  const byEvent = new Map<string, string[]>();
  for (const p of projections) {
    for (const h of foldHandlers(p)) {
      const fn = `fold${h.event}Into${N.type(p.name)}`;
      const run = `await ${reacting}(db, inner, "fold ${h.event} into ${p.name}", (work) => ${fn}(work, event as ${TT.Events}.${h.event}))`;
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
        `            ${run};`,
        `          } catch (err) {`,
        `            const eventId = (event as { ${DELIVERY_ENVELOPE.eventIdKey}?: string }).${DELIVERY_ENVELOPE.eventIdKey} ?? ${TS.randomUUID}();`,
        `            ${renderHonoStoreLogCall("reactorFailed", `handler: "${fn}", event_type: event.type, event_id: eventId, error: err instanceof Error ? err.message : String(err)`).replace(/^requestLog\(\)/, `${TS.requestLog}()`)}`,
        ...(consumed ? [`            __failure ??= { err };`] : []),
        `          }`,
      ].join("\n");
      const call = !relayed
        ? isolated
        : dest === undefined
          ? `if (__destination === undefined) {\n            ${isolated.replace(/\n/g, "\n  ")}\n          }`
          : `if (__destination === ${JSON.stringify(dest)}) {\n            ${run};\n          } else if (__destination === undefined) {\n            ${isolated.replace(/\n/g, "\n  ")}\n          }`;
      const calls = byEvent.get(h.event) ?? [];
      // The notice goes out after the fold's row is committed.
      calls.push(
        noticed.has(p.name)
          ? call.replaceAll(
              `${run};`,
              `${ref(tsNamed(NODE_MODULES.realtime, "publishNotice"))}("${noticeType(p.name)}", ${run});`,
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
      `  _db: ${TT.Db},`,
      `  inner: ${TT.DomainEventDispatcher},`,
      ...(consumed ? [`  _opts: { propagateFailures?: boolean } = {},`] : []),
      `): ${TT.DomainEventDispatcher} {`,
      `  return inner;`,
      `}`,
    ];
  }
  const out = [
    `export function projectionTee(`,
    `  db: ${TT.Db},`,
    `  inner: ${TT.DomainEventDispatcher},`,
    ...(consumed ? [`  opts: { propagateFailures?: boolean } = {},`] : []),
    `): ${TT.DomainEventDispatcher} {`,
    `  return {`,
    `    async dispatch(event: ${TT.Events}.DomainEvent): Promise<void> {`,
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
    out.push(`${pad}const currentUser = ${WORK}.caller.user;`);
  }
  out.push(
    `${pad}if (!(${renderModuleExpr(gate)})) throw new ${TS.ForbiddenError}(${JSON.stringify(
      `Forbidden: projection ${p.name}`,
    )});`,
  );
  return out;
}

/** What a handler body reads a folded projection through (`P.all()` /
 *  `P.get(k)`), and the row's wire object. */
function emitProjectionReaders(
  p: ProjectionIR,
  paged: boolean,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const rowType = storedProjectionRow(p);
  const store = openProjectionStore(p, "work");
  const masked = projectionRowMasks(p).length > 0;
  const recorded = recordsProjection(p, ctx);
  return [
    `export function ${projectionRowsReaderName(p)}(work: ${STORE_WORK}): Promise<${rowType}[]> {`,
    `  return ${store}.all();`,
    "}",
    "",
    ...(paged
      ? [
          `export async function ${projectionPageReaderName(p)}(work: ${STORE_WORK}, ${PAGE_PARAMS}${recorded ? servedParam() : ""}) {`,
          `  const { rows, total } = await ${store}.page(page, pageSize);`,
          `  return ${wirePageCall("rows", masked || recorded ? `(row) => ${projectionWireName(p)}(row${masked ? ", work" : ""}${recorded ? servedArg : ""})` : projectionWireName(p))};`,
          "}",
          "",
        ]
      : []),
    `export function ${projectionRowReaderName(p)}(work: ${STORE_WORK}, key: string): Promise<${rowType} | undefined> {`,
    `  return ${store}.get(key);`,
    "}",
    "",
    // The one place a row leaves by: the read routes and every handler answer
    // through it, as the caller.
    ...exitOf(projectionWireName(p), rowSerializerName(p), recorded),
    // What a body that only reads a row reads it through.
    ...(recorded ? exitOf(projectionShownName(p), rowShownName(p), false) : []),
  ];

  function exitOf(name: string, serializer: string, recorded: boolean): string[] {
    return [
      `export function ${name}(row: ${rowType}${masked ? `, work: ${STORE_WORK}` : ""}${recorded ? servedParam() : ""}) {`,
      `  return ${ref(tsNamed(NODE_MODULES.projectionWires, serializer))}(row${masked ? `, ${TS.userOf}(work.caller)` : ""}${recorded ? servedArg : ""});`,
      "}",
      "",
    ];
  }
}

/** Whether the rows of the folded projection `p` are recorded when they are
 *  answered. */
export const recordsProjection = (
  p: { readonly name: string },
  ctx: EnrichedBoundedContextIR,
): boolean => recordsState({ kind: "projection", name: p.name }, declarerIn(ctx, "projections", p));

/** `orderBoardRowWire`. */
const rowSerializerName = (p: { name: string }): string => `${N.stem(p.name)}RowWire`;

/** The same row, for a body that reads it and answers nothing of it. */
const rowShownName = (p: { name: string }): string => `${N.stem(p.name)}RowShown`;

/** The serializer of one stored row: the declared fields and no column beside
 *  them.  A masked one is null unless the caller satisfies its predicate.  A
 *  recorded row's names it to the answer it goes into. */
function rowSerializer(p: ProjectionIR, ctx: EnrichedBoundedContextIR): string[] {
  const masks = new Map(projectionRowMasks(p).map((m) => [m.name, m.pred] as const));
  const passes = (field: string): string | undefined => {
    const mask = masks.get(field);
    return mask && renderModuleExpr(mask, { thisName: "this", principalExpr: "currentUser" });
  };
  const shape = p.wireShape ?? [];
  const fields = shape.map((f) => {
    if (f.source === "id") return `${f.name}: r.${f.name}`;
    // Every column is nullable, and a stored row holds a value in each required
    // one (`foldRowHoldsValue`): the fold seeds it, and a migration that adds
    // the field to rows already there fills it.
    const optional = f.optional || f.type.kind === "optional";
    const value = storedWire(f.name, f.type, optional, true, ctx);
    const sees = passes(f.name);
    return sees === undefined ? `${f.name}: ${value}` : `${f.name}: ${sees} ? ${value} : null`;
  });
  const recorded = recordsProjection(p, ctx);
  const head = (name: string, served: readonly string[]): string[] => [
    `export function ${name}(`,
    `  r: ${storedProjectionRow(p)},`,
    ...(masks.size > 0 ? [`  currentUser: ${TT.User},`] : []),
    ...served,
    ") {",
  ];
  const shown = [
    ...head(recorded ? rowShownName(p) : rowSerializerName(p), []),
    `  return ${ref(tsNamed(NODE_MODULES.wire, "wire"))}({`,
    ...fields.map((f) => `    ${f},`),
    "  });",
    "}",
  ];
  if (!recorded) return shown;
  const key = p.correlationField;
  const tenant = foldTenancyFor(p)?.metadata[0]?.field;
  return [
    ...shown,
    "",
    ...head(rowSerializerName(p), [`  ${servedParam().slice(2)},`]),
    ...servedStateLines({ kind: "projection", name: p.name }, declarerIn(ctx, "projections", p), {
      row: "r",
      key: key!,
      tenant: tenant && `r.${tenant}`,
      fields: shape.map((f) => f.name),
      passes,
      nullable: (f) => f !== key,
    }),
    `  return ${rowShownName(p)}(r${masks.size > 0 ? ", currentUser" : ""});`,
    "}",
  ];
}

/** `read<P>Rows` — every row of a folded projection, under its read scope. */
export function projectionRowsReaderName(p: { name: string }): string {
  return `read${N.type(p.name)}Rows`;
}

/** The zod schema of one row of a folded projection. */
export function projectionRowSchemaName(p: { name: string }): string {
  return `${N.type(p.name)}Response`;
}

/** `read<P>Page` — one page of the rows, by key, serialized for the caller. */
export function projectionPageReaderName(p: { name: string }): string {
  return `read${N.type(p.name)}Page`;
}

/** `read<P>Row` — one row by its key, `undefined` when absent. */
export function projectionRowReaderName(p: { name: string }): string {
  return `read${N.type(p.name)}Row`;
}

type Row = Pick<ProjectionIR, "name" | "stateFields">;

/** What becomes of a row's wire object: an answer, one the read is recorded for, or a
 *  value the body computes on. */
export type RowAs = "answered" | "recorded" | "shown";

const rowWireCall = (p: Row, serializer: string, row: string, as: RowAs): string =>
  `${serializer}(${row}${projectionRowMasks(p).length > 0 ? `, ${WORK}` : ""}${as === "recorded" ? servedArg : ""})`;

/** A row of `p` as its wire object, for the caller of the body's `work`. */
export const projectionRowWire = (p: Row, row: string, as: RowAs): string =>
  rowWireCall(
    p,
    ref(
      tsNamed(
        NODE_MODULES.projections,
        as === "shown" ? projectionShownName(p) : projectionWireName(p),
      ),
    ),
    row,
    as,
  );

/** The same, in the module that declares the serializer. */
const rowWire = (p: Row, row: string, as: RowAs): string =>
  rowWireCall(p, projectionWireName(p), row, as);

/** `<p>Wire` — a row as the projection's wire object. */
function projectionWireName(p: { name: string }): string {
  return `${N.stem(p.name)}Wire`;
}

/** `<p>Shown` — the same object, for a body that answers nothing of the row.
 *  Only a recorded projection has one. */
function projectionShownName(p: { name: string }): string {
  return `${N.stem(p.name)}Shown`;
}

/** The read routes — GET /<snake> (list) + /<snake>/{key} (by correlation id).
 *  Mounted under `/api/projections` by createApp. */
function emitProjectionRoutes(
  projections: ProjectionIR[],
  ctx: EnrichedBoundedContextIR,
): string[] {
  const forbiddenStatus = wireStatus("forbidden", ctx.structuralErrorStatuses);
  const paged = pagedListReads(ctx).projections;
  // RS-27: a projection row read by its correlation KEY is a by-id read, so its
  // absence is the domain `NotFound` rung and follows a `httpStatus NotFound ->
  // <code>` override — declaration and `onError` arm off the same resolved value.
  const notFoundStatus = wireStatus("not-found", ctx.structuralErrorStatuses);
  const answer = ref(tsNamed(NODE_MODULES.wire, "answer"));
  const anyGate = projections.some((p) => ladderPredicates(projectionLadder(p)).length > 0);
  const out = [
    ...projections.flatMap((p) => emitProjectionReaders(p, paged.has(p.name), ctx)),
    `export function projectionsRoutes(): ${TS.OpenAPIHono} {`,
    `  const app = new ${TS.OpenAPIHono}();`,
    "",
  ];
  for (const p of projections) {
    const T = N.type(p.name);
    const slug = snake(p.name);
    const statuses = projectionRouteStatuses(p, ctx);
    const gated = statuses.list.length > 0;
    const recorded = recordsProjection(p, ctx);
    const as = recorded ? "recorded" : "answered";
    const problemLine = (status: number): string =>
      `        ${status}: { description: ${JSON.stringify(reasonPhrase(status))}, content: { "application/problem+json": { schema: ${TS.ProblemDetails} } } },`;
    // A read is mounted only where the deployable serves it
    // (`servesDerivedRoute`): an api covers the context and no explicit route
    // owns the slot.
    const base = `${API_BASE_PATH}/projections/${slug}`;
    // List.
    const listAt = out.length;
    out.push(`  ${TS.serve}(app,`);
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
    out.push(`    async (__c) => {`);
    out.push(`      const ${WORK} = ${TS.requestWork}(__c);`);
    out.push(...gateLines(p, "      "));
    out.push(`      const rows = await ${projectionRowsReaderName(p)}(${WORK});`);
    const rows =
      recorded || projectionRowMasks(p).length > 0
        ? `rows.map((row) => ${rowWire(p, "row", as)})`
        : `rows.map(${projectionWireName(p)})`;
    out.push(
      `      return ${answer}(__c, ${recordedAnswer(`${ref(tsNamed(NODE_MODULES.wire, "wireList"))}(${rows})`, p.name, WORK)}, 200);`,
    );
    out.push(`    },`);
    out.push(`  );`);
    if (!servesDerivedRoute(ctx, "get", base)) out.splice(listAt);
    // By key.
    const byKeyAt = out.length;
    out.push(`  ${TS.serve}(app,`);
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
    out.push(`    async (__c) => {`);
    out.push(`      const ${WORK} = ${TS.requestWork}(__c);`);
    out.push(`      const { key } = __c.req.valid("param");`);
    // The gate precedes the read: a caller who fails it must not learn whether
    // the key exists.
    out.push(...gateLines(p, "      "));
    out.push(`      const row = await ${projectionRowReaderName(p)}(${WORK}, key);`);
    // RS-27 extends here — a projection row read by its correlation KEY is a
    // by-id read.
    out.push(`      if (!row) ${tsNotFoundThrow(T, "key")}`);
    out.push(
      `      return ${answer}(__c, ${recordedAnswer(rowWire(p, "row", as), p.name, WORK)}, 200);`,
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
  out.push(...databaseArmLines());
  out.push(`    const traceId = c.get("requestId") ?? "";`);
  out.push(
    `    const problem = (status: ${[...new Set(anyGate ? [forbiddenStatus, notFoundStatus, wireStatus("internal")] : [notFoundStatus, wireStatus("internal")])].sort((a, b) => a - b).join(" | ")}, title: string, detail: string, code: string, params?: Parameters<typeof problemParams>[2]) => ${TS.answerProblem}(c, status, { title, detail, code, ...problemParams(code, c.req.path, params) }, { "x-request-id": traceId });`,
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
  out.push(`    console.error(err instanceof Error ? err.stack : String(err));`);
  out.push(
    `    return problem(${wireStatus("internal")}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId });`,
  );
  out.push(`  });`);
  out.push("");
  out.push(`  return app;`);
  out.push(`}`);
  return out;
}
