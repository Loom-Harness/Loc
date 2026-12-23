// ---------------------------------------------------------------------------
// The history store — `<context>/history.store.ts`, node / Hono.
//
// The one module that reads or writes a context's `audit_records` and
// `provenance_records` rows.  One function per aggregate opens its history:
//
//   openOrderHistory(tx).append(order, { action, operationId, before, after })
//   openOrderHistory(tx).lineage(order)        // the drained lineage of a save
//   openOrderHistory(db).trail(order)          // the rows, oldest first
//   openOrderHistory(db).trailPage(order, 1, 20)  // one page of them, and the
//                                              // total; where a handler pages it
//
// Every member takes the row itself, never an id.  The history of a row is as
// visible as the row: only a caller whose repository read answered it holds one
// to pass, so the row is the read's scope and there is no other one to give.  A
// written entry takes its target, its owning tenant and the tagged values it
// leaves out from the row and its aggregate, so no caller can state them wrong.
//
// The actor, the operating org and the request ids are read from the frame the
// call runs in; a write announced later than it ran passes the frame it ran in
// (`by: historyFrame()`).
//
// A trail's actors are resolved here, on the rows
// (`src/ir/plan/history-actor.ts`), so what leaves the store is what the
// viewed tenant may see of who acted.  Which FIELDS the caller may see is the
// serializer's part.
// ---------------------------------------------------------------------------

import { auditSensitiveFields } from "../../../ir/plan/audit-snapshot.js";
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
import { aggHasAuditedTarget } from "../../../ir/util/audit-capability.js";
import { pagesHistoryOf } from "../../../ir/util/paged-run.js";
import { opHasProvSite } from "../../../ir/util/prov-id.js";
import { lines } from "../../../util/code-builder.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { renderHonoStoreLogCall } from "../../_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { aggregateModule, NODE_MODULES } from "../layout.js";
import { T, TT } from "../ts-symbols.js";
import {
  auditSnapshotMembers,
  auditTenancyMembers,
  type HistoryPageSpelling,
  historyCountExpr,
  historyRowsExpr,
} from "./audit-history.js";
import { historyTableOf } from "./history-tables.js";

/** What a deployable can do with an aggregate's history. */
interface Holds {
  readonly appends: boolean;
  readonly lineage: boolean;
  readonly trail: boolean;
}

function holds(ctx: BoundedContextIR, agg: AggregateIR): Holds {
  return {
    appends: aggHasAuditedTarget(agg),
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
    .filter(({ does }) => does.appends || does.lineage || does.trail);
  if (kept.length === 0) return undefined;
  const appends = kept.some(({ does }) => does.appends);
  return `${lines(
    "// Auto-generated.  Do not edit by hand.",
    "//",
    `// The history rows of ${ctx.name}.  Every member takes the row itself: only`,
    "// a caller whose repository read answered it has one, so a trail is as visible",
    "// as its row.",
    ...(appends
      ? [
          "",
          "/** Who runs a command, in which org and which request. */",
          "export function historyFrame() {",
          `  const request = ${T.requestContext}();`,
          "  return {",
          `    actor: ${T.auditActor}(),`,
          `    operatingOrg: ${T.auditOperatingOrg}(),`,
          "    correlationId: request?.correlationId ?? null,",
          "    scopeId: request?.scopeId ?? null,",
          "    parentId: request?.parentId ?? null,",
          "  };",
          "}",
          "",
          "/** One command's effect on a row: its wire value on either side. */",
          "export interface HistoryWrite {",
          "  readonly action: string;",
          "  readonly operationId: string;",
          "  readonly before: unknown;",
          "  readonly after: unknown;",
          "  /** The frame the command ran in, when it is recorded from another. */",
          "  readonly by?: ReturnType<typeof historyFrame>;",
          "}",
        ]
      : []),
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
  const insert = (kind: "audit" | "provenance", pad: string, members: readonly string[]) => [
    usingMikro
      ? `${pad}await conn.insert(${kind === "audit" ? T.auditRecordRowOf : T.provenanceRecordRowOf}.${ctx.name}.${agg.name}, {`
      : `${pad}await conn.insert(${historyTableOf(kind, ctx.name, agg.name, T.schema)}).values({`,
    ...members.map((m) => `${pad}  ${m}`),
    `${pad}});`,
  ];
  return [
    `export function ${historyStoreName(agg)}(db: ${refType(tsNamed(NODE_MODULES.store, "Db"))}) {`,
    `  const conn = ${kit("sqlOf")}<${usingMikro ? TT.EntityManager : TT.NodePgDatabase}>(db);`,
    "  return {",
    ...(does.appends
      ? [
          "    /** Record one command, in the transaction of its write. */",
          `    async append(row: ${row}, write: HistoryWrite): Promise<void> {`,
          "      const by = write.by ?? historyFrame();",
          ...insert("audit", "      ", [
            `auditId: ${T.randomUUID}(),`,
            "operationId: write.operationId,",
            "action: write.action,",
            `targetType: ${type},`,
            "targetId: String(row.id),",
            "actor: by.actor,",
            ...auditSnapshotMembers(agg, "write.before", "write.after", T.auditSnapshots),
            ...auditTenancyMembers(agg, "row", "by.operatingOrg"),
            "at: new Date(),",
            'status: "ok",',
            "correlationId: by.correlationId,",
            "scopeId: by.scopeId,",
            "parentId: by.parentId,",
          ]),
          `      ${renderHonoStoreLogCall("auditRecorded", `action: write.action, target: ${type}, actor: by.actor`, T.requestLog)}`,
          "    },",
        ]
      : []),
    ...(does.lineage
      ? [
          "    /** Record the lineage the row's operations left, in the transaction of",
          "     *  its save. */",
          `    async lineage(row: ${row}): Promise<void> {`,
          "      const drained = row.drainProv();",
          `      const request = ${T.requestContext}();`,
          "      for (const t of drained) {",
          ...insert("provenance", "        ", [
            `traceId: ${T.randomUUID}(),`,
            "snapshotId: t.snapshotId,",
            "targetType: t.target.type,",
            "field: t.target.field,",
            "inputs: t.inputs,",
            "computedValue: t.computedValue,",
            "at: new Date(),",
            "correlationId: request?.correlationId ?? null,",
            "scopeId: request?.scopeId ?? null,",
            "actorId: request?.actorId ?? null,",
            "parentId: request?.parentId ?? null,",
          ]),
          "      }",
          "      if (drained.length > 0) {",
          `        ${renderHonoStoreLogCall("provenanceRecorded", `aggregate: ${type}, count: drained.length`, T.requestLog)}`,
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
    rows: T.auditRecordRowOf,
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
  const tagged = auditSensitiveFields(agg).length > 0;
  const notes = [
    ...(tenant ? ["     *  Each actor is shown as the row's tenant may see them."] : []),
    ...(tagged ? ["     *  A `sensitive(…)` field is in it by name only."] : []),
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
