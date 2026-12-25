// The rows of an aggregate as its repository hands them out and takes them back:
// the types of the gates module (`gates-builder.ts`), spelled for a store.
//
//   async getById(id): Promise<StoredOrder>       every load
//   async save(row: Order | ChangedOrder)         what an act returned
//   async insert(row: NewOrder)                   what the create returned; the row
//                                                 it answers is the stored one
//   async remove(row: RemovedOrder)               what the destroy returned
//
// A `StoredOrder` is the class instance and the read-only row at once, so a body
// may call an operation on it or hand it to the gated function.

import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../ir/util/canonical-lifecycle.js";
import {
  hasSavePreconditions,
  savePreconditionTokenField,
} from "../../ir/util/save-preconditions.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { gateNames } from "./gates-builder.js";
import { aggregateGatesModule } from "./layout.js";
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
