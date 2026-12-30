// The Drizzle guarded write of an aggregate with save-time preconditions
// (relational and embedded saving shapes, whose root scalars are columns; a
// document row reads them out of its `data` column).

import { destroyVersionCheck } from "../../ir/enrich/version-check.js";
import { refusesAlways, savePreconditionTokenField } from "../../ir/plan/index.js";
import type { AggregateIR, BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { rootUpdate } from "./child-rows.js";
import { inWork } from "./open-repository.js";
import {
  deleteReadsWriter,
  EXPECTED_PARAM,
  expectedLocalLine,
  failureLines,
  writeGuard,
} from "./save-precondition-repo.js";
import {
  drizzlePrecondition,
  type SavePreconditionHost,
  storedColumn,
  storedDocumentField,
} from "./save-precondition-sql.js";
import {
  allOf,
  drizzleRootUpdate,
  drizzleStoredRow,
  rowLost,
  tenantOfDelete,
} from "./stored-row.js";
import { DB, T } from "./ts-symbols.js";

/** Where the root's scalars live: their own columns, or the `data` document. */
export type GuardedShape = "columns" | "document";

function hostFor(shape: GuardedShape, writer: string): Omit<SavePreconditionHost, "token"> {
  return { stored: shape === "document" ? storedDocumentField : storedColumn, writer };
}

/** The upsert-free insert-or-guarded-update of a root row, as save-body lines.
 *  `insertValues` / `updateSet` are the TypeScript expressions of the row each
 *  branch writes; `kindPred` is the TPH discriminator conjunct, when any. */
export function savePreconditionGuardedWrite(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  opts: {
    tableName: string;
    indent: string;
    insertValues: string;
    updateSet: string;
    kindPred?: string | null;
    shape?: GuardedShape;
    /** The handle statements run on: the save transaction (`tx`) or the pool. */
    db?: string;
  },
): string[] {
  const { tableName, indent: i, shape = "columns", db = "tx" } = opts;
  const t = `${T.schema}.${tableName}`;
  const host = hostFor(shape, "aggregate");
  const guard = writeGuard(agg, "update", host);
  const stored = drizzleStoredRow(agg, ctx, t, "aggregate");
  const conjuncts = [
    ...stored,
    ...(guard ? [drizzlePrecondition(guard)] : []),
    ...(opts.kindPred ? [opts.kindPred] : []),
  ];
  const update = drizzleRootUpdate(tableName, opts.updateSet, conjuncts, db);
  const root =
    shape === "columns"
      ? rootUpdate(agg, ctx, `${i}  `, update)
      : { lines: [`${i}  const updated = ${update.statement()};`], updated: "updated.length" };
  return [
    ...expectedLocalLine(agg, "aggregate", i),
    `${i}if (isNew) {`,
    `${i}  await ${db}.insert(${t}).values(${opts.insertValues});`,
    `${i}} else {`,
    // Locked, so a row that is there stays until the guarded update: finding
    // nothing then means the precondition failed, not that the row went.  Where
    // every update is refused there is nothing to tell apart, and the lock would
    // need the UPDATE right the runtime role loses on such a table
    // (`renderRuntimeGrants`).
    `${i}  const existingRow = await ${db}.select({ id: ${t}.id }).from(${t}).where(${allOf(stored)})${refusesAlways(agg, "update") ? "" : `.for("update")`};`,
    rowLost(`${i}  `, "existingRow.length === 0", agg, ctx),
    ...root.lines,
    `${i}  if (${root.updated} === 0) {`,
    ...failureLines(
      agg,
      "update",
      "aggregate.id as string",
      `${i}    `,
      host,
      (g) =>
        `(await ${db}.select({ id: ${t}.id }).from(${t}).where(${T.and}(${T.eq}(${t}.id, aggregate.id), ${drizzlePrecondition(g)})).limit(1)).length > 0`,
    ),
    `${i}  }`,
    `${i}}`,
  ];
}

/** `delete(id)` of an aggregate with save-time preconditions: a DELETE whose
 *  WHERE carries the predicate, raising the declared error when no row matched. */
export function savePreconditionDeleteMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  opts: {
    idType: string;
    tableName: string;
    kindPred?: string | null;
    shape?: GuardedShape;
    /** The `observe onDelete` step: the delete then runs in a transaction,
     *  `observe.before` ahead of it, `observe.inTx` after the guarded write
     *  and `observe.after` once it commits. */
    observe?: DeleteObserve;
  },
): string[] {
  const { tableName, shape = "columns", observe } = opts;
  const t = `${T.schema}.${tableName}`;
  const reads = deleteReadsWriter(agg);
  const host = hostFor(shape, "writer");
  const guard = writeGuard(agg, "delete", host);
  const token = savePreconditionTokenField(agg);
  const param = token ? `, ${reads ? EXPECTED_PARAM : `_${EXPECTED_PARAM}`}?: number` : "";
  const conjuncts = [
    ...drizzleStoredRow(agg, ctx, t, "delete"),
    ...(guard ? [drizzlePrecondition(guard)] : []),
    ...(opts.kindPred ? [opts.kindPred] : []),
  ];
  return [
    `  async #delete(id: ${opts.idType}${tenantOfDelete(agg, ctx).param}${param}): Promise<void> {`,
    ...(reads
      ? [
          `    const writer = await this.findById(id);`,
          `    if (!writer) return;`,
          ...expectedLocalLine(agg, "writer", "    "),
        ]
      : []),
    ...(observe?.before ?? []),
    ...onHandle(observe, [
      `    const deleted = await tx.delete(${t}).where(${T.and}(${conjuncts.join(", ")})).returning({ id: ${t}.id });`,
      `    if (deleted.length === 0) {`,
      ...failureLines(
        agg,
        "delete",
        "id as string",
        "      ",
        host,
        (g) =>
          `(await tx.select({ id: ${t}.id }).from(${t}).where(${T.and}(${T.eq}(${t}.id, id), ${drizzlePrecondition(g)})).limit(1)).length > 0`,
      ),
      `    }`,
    ]),
    `  }`,
  ];
}

/** The `observe onDelete` step of a repository `delete` (`repository-builder.ts`). */
export interface DeleteObserve {
  before: string[];
  inTx: string[];
}

/** `body` (4-space indent, over `tx`) in one store call, or in a transaction followed
 *  by the observer step when there is one. */
export function onHandle(observe: DeleteObserve | undefined, body: string[]): string[] {
  if (observe) {
    // The observers write through the same `work`, after the row itself is gone.
    return inWork(DB, "    ", "", indented(body), observe.inTx);
  }
  return [
    `    await this.#work.run(async (handle) => {`,
    `      const tx = ${T.sqlOf}<${DB}>(handle);`,
    ...body.map((l) => `  ${l}`),
    `    });`,
  ];
}

const indented = (body: string[]): string[] => body.map((l) => `    ${l}`);

/** Whether this aggregate's destroy compares the built-in row version: its
 *  `delete` then takes the version the caller loaded and removes only that one. */
export function deletesByRowVersion(agg: AggregateIR): boolean {
  const check = destroyVersionCheck(agg);
  return check.checksVersion !== "none" && check.guard === "row-version";
}

/** `delete(id, expectedVersion?)` of a row-versioned aggregate: a row that moved
 *  (or went) since it was loaded matches nothing and is a conflict, so a gate
 *  judged against the loaded row never removes another version of it. */
export function rowVersionDeleteMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  opts: {
    idType: string;
    tableName: string;
    kindPred?: string | null;
    observe?: DeleteObserve;
  },
): string[] {
  const { tableName, observe } = opts;
  const t = `${T.schema}.${tableName}`;
  const conjuncts = [
    ...drizzleStoredRow(agg, ctx, t, "delete"),
    `expectedVersion === undefined ? undefined : ${T.eq}(${t}.rowVersion, expectedVersion)`,
    ...(opts.kindPred ? [opts.kindPred] : []),
  ];
  return [
    `  async #delete(id: ${opts.idType}${tenantOfDelete(agg, ctx).param}, expectedVersion?: number): Promise<void> {`,
    ...(observe?.before ?? []),
    ...onHandle(observe, [
      `    const deleted = await tx.delete(${t}).where(${T.and}(${conjuncts.join(", ")})).returning({ id: ${t}.id });`,
      `    if (expectedVersion !== undefined && deleted.length === 0) {`,
      `      throw new ${T.ConcurrencyError}("${agg.name}", id as string);`,
      `    }`,
    ]),
    `  }`,
  ];
}
