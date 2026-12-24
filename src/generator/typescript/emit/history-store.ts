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
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
} from "../../../ir/types/loom-ir.js";
import { pagesHistoryOf } from "../../../ir/util/paged-run.js";
import { opHasProvSite } from "../../../ir/util/prov-id.js";
import { lines } from "../../../util/code-builder.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { renderHonoStoreLogCall } from "../../_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { aggregateModule, NODE_MODULES } from "../layout.js";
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
): string | undefined {
  const kept = ctx.aggregates
    .map((agg) => ({ agg, does: holds(ctx, agg) }))
    .filter(({ does }) => does.lineage || does.trail);
  if (kept.length === 0) return undefined;
  return `${lines(
    "// Auto-generated.  Do not edit by hand.",
    "//",
    `// The history rows of ${ctx.name}.  Every member takes the row itself: only`,
    "// a caller whose repository read answered it has one, so a trail is as visible",
    "// as its row.",
    ...kept.flatMap(({ agg, does }) => [
      "",
      ...openerLines(ctx, agg as EnrichedAggregateIR, does, usingMikro, actors),
    ]),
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
    ...(does.trail ? trailLines(ctx, agg, row, usingMikro, actors) : []),
    "  };",
    "}",
  ];
}

function trailLines(
  ctx: BoundedContextIR,
  agg: EnrichedAggregateIR,
  row: string,
  usingMikro: boolean,
  actors: HistoryActorHosts | undefined,
): string[] {
  const tenant = resolvesHistoryActors(actors, ctx, agg) ? historyActorTenant(agg) : undefined;
  const spelling = {
    and: T.and,
    db: "conn",
    eq: T.eq,
    id: "String(row.id)",
    rows: "",
    schema: T.schema,
  };
  const rowType = `${history("AuditHistoryRow")}[]`;
  const select = (page?: HistoryPageSpelling): string[] => {
    const [first, ...rest] = historyRowsExpr(ctx.name, agg, usingMikro, spelling, page);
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
          `      const total = ${historyCountExpr(ctx.name, agg, usingMikro, spelling)};`,
          ...select({ limit: "pageSize", offset: "(page - 1) * pageSize" }),
          `      return { rows: ${resolved ? `await ${resolved}` : "rows"}, total };`,
          "    },",
        ]
      : []),
  ];
}
