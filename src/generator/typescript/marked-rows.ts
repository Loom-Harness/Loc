// The rows of an aggregate as its repository hands them out and takes them back:
// the types of the gates module (`gates-builder.ts`), spelled for a store.
//
//   async getById(id): Promise<StoredOrder>       every load
//   async save(row: Order | ChangedOrder)         what an act returned
//   async saveAll(rows: ChangedOrder[])           several of them, written in id order;
//                                                 where a handler does (`save-order.ts`)
//   async insert(row: NewOrder)                   what the create returned; the row
//                                                 it answers is the stored one
//   async remove(row: RemovedOrder)               what the destroy returned
//
// A `StoredOrder` is the class instance and the read-only row at once, so a body
// may call an operation on it or hand it to the gated function.

import { writesTogether } from "../../ir/plan/save-order.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import {
  hasSavePreconditions,
  savePreconditionTokenField,
} from "../../ir/util/save-preconditions.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { renderHonoStoreLogCall } from "../_obs/render-hono.js";
import { gateNames } from "./gates-builder.js";
import { aggregateGatesModule } from "./layout.js";
import { openOnWork } from "./open-repository.js";
import { deletesByRowVersion } from "./repository-guarded-write.js";
import { EXPECTED_PARAM, expectedParam } from "./save-precondition-repo.js";
import { T } from "./ts-symbols.js";

const rowType = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  kind: "loaded" | "stored" | "changed" | "fresh" | "removed",
): string => refType(tsNamed(aggregateGatesModule(agg.name), gateNames(agg, ctx)[kind]));

/** The type of a row a load answers. */
export const storedRowType = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): string =>
  rowType(agg, ctx, "stored");

/** The row types the port of a repository tells apart. */
export type PortRowTypes = Readonly<
  Record<"loaded" | "stored" | "changed" | "fresh" | "removed", string>
>;
export const portRowTypes = (agg: EnrichedAggregateIR, ctx: BoundedContextIR): PortRowTypes => ({
  loaded: rowType(agg, ctx, "loaded"),
  stored: rowType(agg, ctx, "stored"),
  changed: rowType(agg, ctx, "changed"),
  fresh: rowType(agg, ctx, "fresh"),
  removed: rowType(agg, ctx, "removed"),
});

/** `expr`, an instance built from a stored row, marked as loaded. */
export const markLoaded = (agg: EnrichedAggregateIR, ctx: BoundedContextIR, expr: string): string =>
  `${expr} as ${storedRowType(agg, ctx)}`;

/** The head of `save`, with `aggregate` bound to the instance the body writes.
 *  An act still running on the row is refused before anything is read. */
export function saveOpening(agg: EnrichedAggregateIR, ctx: BoundedContextIR, params = ""): string {
  return [
    `  async save(row: ${agg.name} | ${rowType(agg, ctx, "changed")}${params}): Promise<void> {`,
    `    ${T.assertSettled}(row);`,
    `    const aggregate = row as ${agg.name};`,
  ].join("\n");
}

/** `insert` and, for an aggregate with a destroy, `remove`.  A row-versioned one
 *  is removed at the version the caller names, else at the row's own. */
export function markedWrites(agg: EnrichedAggregateIR, ctx: BoundedContextIR): string {
  const insert = [
    `  async insert(row: ${rowType(agg, ctx, "fresh")}): Promise<${storedRowType(agg, ctx)}> {`,
    `    await this.save(row as unknown as ${agg.name});`,
    `    return ${markLoaded(agg, ctx, "row as unknown")};`,
    `  }`,
    ...(writesTogether(ctx, agg.name)
      ? [
          "",
          `  /** Store changed rows in the order of their ids, so that two requests changing the`,
          `   *  same rows wait for each other instead of deadlocking.  Their events go out in the`,
          `   *  order given.  An \`undefined\` is skipped. */`,
          `  async saveAll(rows: readonly (${rowType(agg, ctx, "changed")} | undefined)[]): Promise<void> {`,
          `    await this.work.inIdOrder(rows, (work, row) => ${openOnWork(`${agg.name}Repository`)}.save(row));`,
          `  }`,
        ]
      : []),
  ];
  if (!canonicalDestroy(agg)) return insert.join("\n");
  const [param, version] = hasSavePreconditions(agg)
    ? [expectedParam(agg), savePreconditionTokenField(agg) ? `, ${EXPECTED_PARAM}` : ""]
    : deletesByRowVersion(agg)
      ? [`, ${EXPECTED_PARAM}?: number`, `, ${EXPECTED_PARAM} ?? row.${ROW_VERSION_FIELD}`]
      : ["", ""];
  return [
    ...insert,
    "",
    `  async remove(row: ${rowType(agg, ctx, "removed")}${param}): Promise<void> {`,
    `    await this.delete(row.id${version});`,
    `  }`,
  ].join("\n");
}

/** `insertAll` of the audit store, for the entries the app itself writes (an observer's,
 *  the record of an override): one INSERT, each entry for the tenant whose row it is
 *  about.  `write` is the store call, over `ROWS`, and `row` one row of it, over `entry`.
 *  Empty for every other aggregate. */
export function insertAllMember(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  write: string,
  row: string,
): string[] {
  if (agg.name !== AUDIT_ENTRY_AGGREGATE) return [];
  const tenanted = agg.fields.some((f) => f.name === "tenantId");
  const fresh = rowType(agg, ctx, "fresh");
  const entry = (r: string): string => `(${r} as unknown as ${agg.name})`;
  return [
    "",
    `  /** @internal Entries the app itself writes, in one INSERT.  An entry is written once, so`,
    `   *  none is looked up${tenanted ? "; its tenant is the one whose row it is about" : ""}. */`,
    `  async insertAll(rows: readonly { row: ${fresh}${tenanted ? "; tenant: string" : ""} }[]): Promise<void> {`,
    "    if (rows.length === 0) return;",
    `    const entries = rows.map(({ row${tenanted ? ", tenant" : ""} }) => ${entry("row")}${tenanted ? "._heldBy(tenant)" : ""});`,
    `    await ${write.replace("ROWS", `entries.map((entry) => (${row}))`)};`,
    "    for (const entry of entries) {",
    `      ${T.storedRow}(entry);`,
    `      ${renderHonoStoreLogCall("repositorySave", `aggregate: ${JSON.stringify(agg.name)}, id: entry.id as string`, T.requestLog)}`,
    "    }",
    "  }",
  ];
}
