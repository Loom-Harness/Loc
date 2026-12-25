// ---------------------------------------------------------------------------
// The reads of one row's history — `<context>/<aggregate>.history.query.ts`,
// node / Hono (docs/audit.md → "Reading history").
//
// Every history read goes through these: the derived route and a
// `queryHandler`'s `X.history(id)`, so a trail has one place where its row is
// looked up and one serializer.
//
//   1. The row is read through its own repository first.  An absent row, one of
//      another tenant and one a row rule hides are all `null`, the same answer
//      the entity read gives, so a history tells nothing about which rows exist.
//   2. The store reads the trail of that row and resolves its actors.
//   3. `<aggregate>HistoryWire` makes each entry a value a route can answer.
//
// The gate (`read AuditEntry` and the row's own) is the caller's and runs ahead.
// ---------------------------------------------------------------------------

import type { BoundedContextIR, EnrichedAggregateIR } from "../../../ir/types/loom-ir.js";
import { pagesHistoryOf } from "../../../ir/util/paged-run.js";
import { lines } from "../../../util/code-builder.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import {
  historyQueryModule,
  historyStoreModule,
  NODE_MODULES,
  repositoryModule,
} from "../layout.js";
import { openRepository } from "../open-repository.js";
import { ownHandle } from "../own-handle.js";
import { heldRead, recordsRow, servedArg } from "../read-record.js";
import { T, TT } from "../ts-symbols.js";
import { historyWireRef } from "./audit-history.js";
import { historyStoreName } from "./history-store.js";

const readerName = (agg: { name: string }): string => `read${agg.name}History`;

/** `readOrderHistory(db, id)`: the row's whole history, or null where the entity
 *  read answers none. */
export const historyReaderRef = (agg: { name: string }): string =>
  ref(tsNamed(historyQueryModule(agg.name), readerName(agg)));

/** `readOrderHistoryPage(db, id, page, pageSize)`: one page of it. */
export const historyPageReaderRef = (agg: { name: string }): string =>
  ref(tsNamed(historyQueryModule(agg.name), `${readerName(agg)}Page`));

export function renderHistoryQuery(
  ctx: BoundedContextIR,
  agg: EnrichedAggregateIR,
  usingMikro: boolean,
  /** The context's database, on a deployable with several. */
  database: string | undefined,
): string {
  const handle = usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`;
  const db = database === undefined ? "db" : "given";
  const kit = (name: string): string => ref(tsNamed(NODE_MODULES.wire, name));
  const repository = ref(tsNamed(repositoryModule(agg.name), `${agg.name}Repository`));
  const open = `${ref(tsNamed(historyStoreModule(ctx.name), historyStoreName(agg)))}(db)`;
  // A recorded read hands its entries over held: its caller answers them or not.
  const recorded = recordsRow(agg, ctx);
  const entry = recorded
    ? `(e) => ${historyWireRef(agg)}(e, row${servedArg})`
    : `(e) => ${historyWireRef(agg)}(e)`;
  const handed = (value: string): string => (recorded ? heldRead(value) : value);
  const row = [
    ...(database === undefined ? [] : [`  const db = ${ownHandle(database, "given")};`]),
    `  const row = await ${openRepository(repository, "db", T.NoopDomainEventDispatcher)}.findById(${T.Ids}.${agg.name}Id(id));`,
    "  if (row === null) return null;",
  ];
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "",
    `/** The history of one ${agg.name}, oldest first; null where the row itself would`,
    " *  not be answered. */",
    `export async function ${readerName(agg)}(${db}: ${handle}, id: string) {`,
    ...row,
    `  const entries = await ${open}.trail(row);`,
    `  return ${handed(`${kit("wireList")}(entries.map(${entry}))`)};`,
    "}",
    ...(pagesHistoryOf(ctx, agg.name)
      ? [
          "",
          "/** One page of it, with the counts of the whole. */",
          `export async function ${readerName(agg)}Page(${db}: ${handle}, id: string, page: number, pageSize: number) {`,
          ...row,
          `  const { rows: items, total } = await ${open}.trailPage(row, page, pageSize);`,
          ...(recorded
            ? [
                `  return ${handed(`${kit("wirePage")}({ items, page, pageSize, total, totalPages: Math.ceil(total / pageSize) }, ${entry})`)};`,
              ]
            : [
                `  return ${kit("wirePage")}(`,
                "    { items, page, pageSize, total, totalPages: Math.ceil(total / pageSize) },",
                `    ${historyWireRef(agg)},`,
                "  );",
              ]),
          "}",
        ]
      : []),
  );
}
