// ---------------------------------------------------------------------------
// The history store — `<context>/history.store.ts`, node / Hono.
//
// The one module that reads a context's change trail and reads or writes its
// `provenance_records` rows.  The trail's entries are written by the save itself
// (`is changeAudited`, whose observers append them), so there is no member that
// records one.  One function per aggregate opens its history:
//
//   openOrderHistory(tx).lineage(order)        // the drained lineage of a save
//   openOrderHistory(db).trail(order)          // the rows, oldest first
//   openOrderHistory(db).trailPage(order, 1, 20)  // one page of them, and the
//                                              // total; where a handler pages it
//
// Every member takes the row itself, never an id.  The history of a row is as
// visible as the row: only a caller whose repository read answered it holds one
// to pass, so the row is the read's scope and there is no other one to give.
//
// A trail's actors are resolved here, on the rows
// (`src/ir/plan/history-actor.ts`), so what leaves the store is what the
// viewed tenant may see of who acted.  Which FIELDS the caller may see is the
// serializer's part.
// ---------------------------------------------------------------------------

import {
  type HistoryActorHosts,
  historyActorTenant,
  resolvesHistoryActors,
} from "../../../ir/plan/history-actor.js";
import { OVERRIDE_KIND } from "../../../ir/plan/override-record.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
} from "../../../ir/types/loom-ir.js";
import { pagesHistoryOf } from "../../../ir/util/paged-run.js";
import { opHasProvSite } from "../../../ir/util/prov-id.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../../util/builtin-type-names.js";
import { lines } from "../../../util/code-builder.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { renderHonoStoreLogCall } from "../../_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import {
  aggregateModule,
  authModule,
  barrel,
  NODE_MODULES,
  obsModule,
  repositoryModule,
} from "../layout.js";
import { ownHandle } from "../own-handle.js";
import { T, TT } from "../ts-symbols.js";
import { type HistoryPageSpelling, historyCountExpr, historyRowsExpr } from "./audit-history.js";
import { historyTableOf } from "./history-tables.js";

/** What a deployable can do with an aggregate's history. */
interface Holds {
  readonly lineage: boolean;
  readonly trail: boolean;
}

function holds(ctx: BoundedContextIR, agg: AggregateIR): Holds {
  return {
    lineage: agg.operations.some(opHasProvSite),
    trail: ctx.repositories.some((r) => r.aggregateName === agg.name && !!r.historyFind),
  };
}

/** What the `override` entries of a context are written with. */
export interface OverrideWrite {
  /** The tenancy registry: an entry names the tenant entered as a row of it. */
  readonly registry: string;
  /** The context's database, on a deployable with several. */
  readonly database: string | undefined;
}

/** The function that records an entry into another tenant. */
export const RECORD_OVERRIDE = "recordOverride";

/** `recordOverride()`: called first inside a `with currentTenant` block, in the
 *  frame of the tenant entered, which it reads.  The entry is built there and
 *  written once the outermost transaction has settled
 *  (`src/ir/plan/override-record.ts`). */
function overrideLines(
  ctx: BoundedContextIR,
  { registry, database }: OverrideWrite,
  usingMikro: boolean,
): string[] {
  const command = (name: string): string => ref(tsNamed(obsModule("command"), name));
  const entry = ref(tsNamed(aggregateModule(AUDIT_ENTRY_AGGREGATE), AUDIT_ENTRY_AGGREGATE));
  const repository = ref(
    tsNamed(repositoryModule(AUDIT_ENTRY_AGGREGATE), `${AUDIT_ENTRY_AGGREGATE}Repository`),
  );
  const handle = usingMikro
    ? `${kit("sqlOf")}<${TT.EntityManager}>(db).fork()`
    : `${kit("sqlOf")}<${TT.NodePgDatabase}<typeof ${TT.schema}>>(db)`;
  const held = ctx.aggregates.some(
    (a) => a.name === AUDIT_ENTRY_AGGREGATE && a.fields.some((f) => f.name === "tenantId"),
  );
  return [
    "/** Record that the running command entered the tenant of the current frame.  The",
    " *  entry is kept when the command rolls back. */",
    `export function ${RECORD_OVERRIDE}(): void {`,
    `  const tenant = ${ref(tsNamed(authModule("middleware"), "currentEventOrigin"))}()?.tenant ?? "";`,
    `  const { name, id } = ${command("currentCommand")}();`,
    `  const entry = ${entry}.create({`,
    `    ...${command("auditFrame")}(),`,
    `    kind: ${ref(tsNamed(barrel("value-objects"), "AuditKind"))}.${OVERRIDE_KIND},`,
    `    targetType: ${JSON.stringify(registry)},`,
    "    targetId: tenant,",
    "    action: name,",
    "    commandId: id,",
    "    operatingTenant: tenant,",
    `    actor: ${command("currentPrincipalCopy")}(),`,
    "    at: new Date(),",
    `  })${held ? "._heldBy(tenant)" : ""};`,
    `  ${ref(tsNamed(NODE_MODULES.settledWrites, "afterSettled"))}((db) =>`,
    `    new ${repository}(${ownHandle(database, handle)}, ${T.NoopDomainEventDispatcher}).save(entry),`,
    "  );",
    "}",
  ];
}

/** The function that opens `agg`'s history. */
export function historyStoreName(agg: { name: string }): string {
  return `open${DOMAIN_NAMES.ts.type(agg.name)}History`;
}

const kit = (name: string): string => ref(tsNamed(NODE_MODULES.store, name));
const history = (name: string): string => refType(tsNamed(NODE_MODULES.entityHistory, name));

/** `<context>/history.store.ts`, or undefined for a context that keeps no
 *  history. */
export function renderHistoryStore(
  ctx: BoundedContextIR,
  usingMikro: boolean,
  actors: HistoryActorHosts | undefined,
  /** Given when the context records the tenants its bodies enter. */
  overrides?: OverrideWrite,
): string | undefined {
  const kept = ctx.aggregates
    .map((agg) => ({ agg, does: holds(ctx, agg) }))
    .filter(({ does }) => does.lineage || does.trail);
  if (kept.length === 0 && !overrides) return undefined;
  return `${lines(
    "// Auto-generated.  Do not edit by hand.",
    "//",
    `// The history rows of ${ctx.name}.`,
    ...(kept.length > 0
      ? [
          "// An opened history takes the row itself: only a caller whose repository",
          "// read answered it has one, so a trail is as visible as its row.",
        ]
      : []),
    ...kept.flatMap(({ agg, does }) => [
      "",
      ...openerLines(ctx, agg as EnrichedAggregateIR, does, usingMikro, actors),
    ]),
    ...(overrides ? ["", ...overrideLines(ctx, overrides, usingMikro)] : []),
  )}\n`;
}

function openerLines(
  ctx: BoundedContextIR,
  agg: EnrichedAggregateIR,
  does: Holds,
  usingMikro: boolean,
  actors: HistoryActorHosts | undefined,
): string[] {
  // The type of the row every member takes.  A freshly created aggregate has it
  // too; a type only a repository read answers belongs here once there is one.
  const row = refType(tsNamed(aggregateModule(agg.name), agg.name));
  const type = JSON.stringify(agg.name);
  const insert = (pad: string, members: readonly string[]) => [
    usingMikro
      ? `${pad}await conn.insert(${T.provenanceRecordRowOf}.${ctx.name}.${agg.name}, {`
      : `${pad}await conn.insert(${historyTableOf("provenance", ctx.name, agg.name, T.schema)}).values({`,
    ...members.map((m) => `${pad}  ${m}`),
    `${pad}});`,
  ];
  return [
    `export function ${historyStoreName(agg)}(db: ${refType(tsNamed(NODE_MODULES.store, "Db"))}) {`,
    `  const conn = ${kit("sqlOf")}<${usingMikro ? TT.EntityManager : TT.NodePgDatabase}>(db);`,
    "  return {",
    ...(does.lineage
      ? [
          "    /** Record the lineage the row's operations left, in the transaction of",
          "     *  its save. */",
          `    async lineage(row: ${row}): Promise<void> {`,
          "      const lineage = row.drainLineage();",
          `      const request = ${T.requestContext}();`,
          "      for (const entry of lineage) {",
          ...insert("        ", [
            `traceId: ${T.randomUUID}(),`,
            "snapshotId: entry.snapshotId,",
            "targetType: entry.target.type,",
            "field: entry.target.field,",
            "inputs: entry.inputs,",
            "computedValue: entry.computedValue,",
            "at: new Date(),",
            "correlationId: request?.correlationId ?? null,",
            "scopeId: request?.scopeId ?? null,",
            "actorId: request?.actorId ?? null,",
            "parentId: request?.parentId ?? null,",
          ]),
          "      }",
          "      if (lineage.length > 0) {",
          `        ${renderHonoStoreLogCall("provenanceRecorded", `aggregate: ${type}, count: lineage.length`, T.requestLog)}`,
          "      }",
          "    },",
        ]
      : []),
    ...(does.trail ? trailLines(ctx, agg, row, actors) : []),
    "  };",
    "}",
  ];
}

function trailLines(
  ctx: BoundedContextIR,
  agg: EnrichedAggregateIR,
  row: string,
  actors: HistoryActorHosts | undefined,
): string[] {
  const tenant = resolvesHistoryActors(actors, ctx, agg) ? historyActorTenant(agg) : undefined;
  const spelling = {
    and: T.and,
    db: "conn",
    eq: T.eq,
    id: "String(row.id)",
    schema: T.schema,
  };
  const rowType = `${history("AuditHistoryRow")}[]`;
  const select = (page?: HistoryPageSpelling): string[] => {
    const [first, ...rest] = historyRowsExpr(agg, spelling, page);
    return [`      const rows: ${rowType} = ${first}`, ...rest.map((l) => `      ${l}`)];
  };
  const resolved = tenant
    ? `${T.resolveHistoryActors}(db, rows, ${
        tenant.kind === "self" ? "String(row.id)" : `String(row.${tenant.field} ?? "")`
      })`
    : undefined;
  const notes = [
    ...(tenant ? ["     *  Each actor is shown as the row's tenant may see them."] : []),
  ];
  return [
    "    /** The row's history, oldest first.",
    ...notes,
    "     */",
    `    async trail(row: ${row}): Promise<${rowType}> {`,
    ...select(),
    `      return ${resolved ?? "rows"};`,
    "    },",
    ...(pagesHistoryOf(ctx, agg.name)
      ? [
          "    /** One page of the row's history, oldest first, and how many entries the",
          "     *  whole of it has.",
          ...notes,
          "     */",
          `    async trailPage(row: ${row}, page: number, pageSize: number): Promise<{ rows: ${rowType}; total: number }> {`,
          `      const total = ${historyCountExpr(agg, spelling)};`,
          ...select({ limit: "pageSize", offset: "(page - 1) * pageSize" }),
          `      return { rows: ${resolved ? `await ${resolved}` : "rows"}, total };`,
          "    },",
        ]
      : []),
  ];
}
