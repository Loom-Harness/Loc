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
import { aggregateHasProvSite } from "../../../ir/util/prov-id.js";
import { tenantField } from "../../../ir/util/tenant-field.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../../util/builtin-type-names.js";
import { lines } from "../../../util/code-builder.js";
import { ref } from "../../_imports/symbol.js";
import { refType, tsNamed } from "../../_imports/ts.js";
import { renderHonoStoreLogCall } from "../../_obs/render-hono.js";
import { DOMAIN_NAMES, tsHeldTableConst } from "../../_symbols/plan.js";
import { gateNames } from "../gates-builder.js";
import {
  aggregateGatesModule,
  aggregateModule,
  authModule,
  barrel,
  NODE_MODULES,
  obsModule,
  repositoryModule,
} from "../layout.js";
import { openOnWork, STORE_WORK } from "../open-repository.js";
import { T, TT } from "../ts-symbols.js";
import { type HistoryPageSpelling, historyCountExpr, historyRowsExpr } from "./audit-history.js";
import { historyTableOf } from "./history-tables.js";
import { lineageRowMembers } from "./lineage-row.js";

/** What a deployable can do with an aggregate's history. */
interface Holds {
  readonly lineage: boolean;
  readonly trail: boolean;
}

function holds(ctx: BoundedContextIR, agg: AggregateIR): Holds {
  return {
    lineage: aggregateHasProvSite(agg),
    trail: ctx.repositories.some((r) => r.aggregateName === agg.name && !!r.historyFind),
  };
}

/** The function that records an entry into another tenant. */
export const RECORD_OVERRIDE = "recordOverride";

/** `recordOverride(work)`: called first inside a `with currentTenant` block, with the
 *  `work` of the tenant entered.  The entry is built there and written apart
 *  (`src/ir/plan/override-record.ts`). */
function overrideLines(ctx: BoundedContextIR, registry: string): string[] {
  const command = (name: string): string => ref(tsNamed(obsModule("command"), name));
  const store = ctx.aggregates.find((a) => a.name === AUDIT_ENTRY_AGGREGATE) as EnrichedAggregateIR;
  const create = ref(
    tsNamed(aggregateGatesModule(AUDIT_ENTRY_AGGREGATE), gateNames(store, ctx).create),
  );
  const repository = ref(
    tsNamed(repositoryModule(AUDIT_ENTRY_AGGREGATE), `${AUDIT_ENTRY_AGGREGATE}Repository`),
  );
  const held = tenantField(store) !== undefined;
  return [
    "/** Record that the running command entered the tenant `work` is for.  The entry is",
    " *  kept when the command rolls back. */",
    `export async function ${RECORD_OVERRIDE}(work: ${STORE_WORK}): Promise<void> {`,
    `  const tenant = work.caller.tenant ?? null;`,
    "  if (tenant === null) return;",
    `  const { name, id } = ${command("currentCommand")}();`,
    `  const input = {`,
    `    ...${command("auditContext")}(work.caller),`,
    `    kind: ${ref(tsNamed(barrel("value-objects"), "AuditKind"))}.${OVERRIDE_KIND},`,
    `    targetType: ${JSON.stringify(registry)},`,
    "    targetId: tenant,",
    "    action: name,",
    "    commandId: id,",
    "    operatingTenant: tenant,",
    `    actor: ${command("callerCopy")}(work.caller),`,
    "    at: new Date(),",
    "  };",
    `  const system = ${ref(tsNamed(authModule("callers"), "systemFor"))}(work.caller, "override record");`,
    "  await work.apart(system, async (work) => {",
    `    const row = await ${create}(work, input);`,
    `    await ${openOnWork(repository, "work")}.insertAll([{ row${held ? ", tenant" : ""} }]);`,
    "  });",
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
  /** The tenancy registry, when the context records the tenants its bodies enter: an
   *  entry names the tenant entered as a row of it. */
  overrides?: string,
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
    ...(overrides ? ["", ...overrideLines(ctx, overrides)] : []),
  )}\n`;
}

function openerLines(
  ctx: BoundedContextIR,
  agg: EnrichedAggregateIR,
  does: Holds,
  usingMikro: boolean,
  actors: HistoryActorHosts | undefined,
): string[] {
  // Every member takes the row as a body holds it.  Only a repository or a gated function
  // marks one, so nobody can make up a row to read the history of.
  const names = gateNames(agg, ctx);
  const row = [names.loaded, names.changed, names.fresh]
    .map((name) => refType(tsNamed(aggregateGatesModule(agg.name), name)))
    .join(" | ");
  const instance = refType(tsNamed(aggregateModule(agg.name), agg.name));
  const type = JSON.stringify(agg.name);
  const insert = (pad: string, members: readonly string[]) => [
    usingMikro
      ? `${pad}await conn.insert(${T.provenanceRecordRowOf}.${ctx.name}.${agg.name}, {`
      : `${pad}await conn.insert(${historyTableOf(ctx.name, agg.name, T.schema)}).values({`,
    ...members.map((m) => `${pad}  ${m}`),
    `${pad}});`,
  ];
  return [
    `export function ${historyStoreName(agg)}(db: ${refType(tsNamed(NODE_MODULES.store, "Db"))}, ${does.lineage || resolvesHistoryActors(actors, ctx, agg) ? "by" : "_by"}: ${refType(tsNamed(authModule("callers"), "Anyone"))}) {`,
    `  const conn = ${kit("sqlOf")}<${usingMikro ? TT.EntityManager : TT.NodePgDatabase}>(db);`,
    "  return {",
    ...(does.lineage
      ? [
          "    /** Record the lineage the row's operations left, in the transaction of",
          "     *  its save. */",
          `    async lineage(row: ${row}): Promise<void> {`,
          `      const lineage = (row as unknown as ${instance}).drainLineage();`,
          `      const trace = { ...${ref(tsNamed(obsModule("als"), "traceIds"))}(), actorId: ${T.stampedBy}(by).actorId };`,
          "      for (const entry of lineage) {",
          ...insert("        ", lineageRowMembers(agg, "entry", "row", "trace")),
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
    table: `${T.schema}.${tsHeldTableConst({ name: AUDIT_ENTRY_AGGREGATE, builtin: true }, ctx)}`,
  };
  const rowType = `${history("AuditHistoryRow")}[]`;
  const select = (page?: HistoryPageSpelling): string[] => {
    const [first, ...rest] = historyRowsExpr(agg, spelling, page);
    return [`      const rows: ${rowType} = ${first}`, ...rest.map((l) => `      ${l}`)];
  };
  const resolved = tenant
    ? `${T.resolveHistoryActors}(db, rows, ${
        tenant.kind === "self" ? "String(row.id)" : `String(row.${tenant.field} ?? "")`
      }, by)`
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
