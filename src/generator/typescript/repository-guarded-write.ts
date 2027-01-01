// The Drizzle guarded write of an aggregate with save-time preconditions
// (relational and embedded saving shapes, whose root scalars are columns; a
// document row reads them out of its `data` column).

import { refusesAlways, savePreconditionTokenField } from "../../ir/plan/index.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { keptAtLines, rootUpdateLine } from "./child-rows.js";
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
  drizzleAtVersion,
  drizzleVersionNow,
  refusesLostSave,
  STORED_AT,
  savedVersionOnUpdate,
  storedAtLines,
  unmatchedGuardedDelete,
  unmatchedWrite,
} from "./saved-version.js";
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
    updateSet: (rowVersion: string) => string;
    kindPred?: string | null;
    shape?: GuardedShape;
    /** The rows below the root are in tables of their own. */
    keepsRows?: boolean;
  },
): string[] {
  const { tableName, indent: i, shape = "columns" } = opts;
  const t = `${T.schema}.${tableName}`;
  const host = hostFor(shape, "aggregate");
  const guard = writeGuard(agg, "update", host);
  const stored = drizzleStoredRow(agg, ctx, t, "aggregate");
  const conjuncts = [
    ...stored,
    ...(guard ? [drizzlePrecondition(guard)] : []),
    ...(opts.kindPred ? [opts.kindPred] : []),
  ];
  const root = drizzleRootUpdate(tableName, opts.updateSet(`${STORED_AT} + 1`), conjuncts);
  // Where every update is refused, the declared error is the answer whatever the version.
  const refused = refusesAlways(agg, "update");
  return [
    ...expectedLocalLine(agg, "aggregate", i),
    `${i}if (isNew) {`,
    `${i}  await tx.insert(${t}).values(${opts.insertValues});`,
    `${i}} else {`,
    // Locked, so a row that is there stays until the guarded update: finding
    // nothing then means the precondition failed, not that the row went.  Where
    // every update is refused there is nothing to tell apart, and the lock would
    // need the UPDATE right the runtime role loses on such a table
    // (`renderRuntimeGrants`).
    `${i}  const [existingRow] = await tx.select({ ${ROW_VERSION_FIELD}: ${t}.${ROW_VERSION_FIELD} }).from(${t}).where(${allOf(stored)})${refused ? "" : `.for("update")`};`,
    rowLost(`${i}  `, "existingRow === undefined", agg, ctx),
    ...storedAtLines(agg, `${i}  `, `existingRow.${ROW_VERSION_FIELD}`, refused),
    rootUpdateLine(`${i}  `, root),
    `${i}  if (${root.matchedNone}) {`,
    ...failureLines(
      agg,
      "update",
      "aggregate.id as string",
      `${i}    `,
      host,
      (g) =>
        `(await tx.select({ id: ${t}.id }).from(${t}).where(${T.and}(${T.eq}(${t}.id, aggregate.id), ${drizzlePrecondition(g)})).limit(1)).length > 0`,
    ),
    `${i}  }`,
    savedVersionOnUpdate(`${i}  `, STORED_AT),
    ...(opts.keepsRows ? keptAtLines(agg, ctx, `${i}  `, STORED_AT) : []),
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
  const param = `${refusesLostSave(agg) ? `, ${STORED_AT}: number` : ""}${token ? `, ${reads ? EXPECTED_PARAM : `_${EXPECTED_PARAM}`}?: number` : ""}`;
  const conjuncts = [
    ...drizzleStoredRow(agg, ctx, t, "delete"),
    ...(refusesLostSave(agg) ? [drizzleAtVersion(tableName, STORED_AT)] : []),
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
      ...unmatchedGuardedDelete(agg, drizzleVersionNow(agg, ctx, tableName, "delete")),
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

/** `delete(id, expected)`: a row that was saved since it was loaded matches nothing, so a gate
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
  const named = drizzleStoredRow(agg, ctx, t, "delete");
  const kind = opts.kindPred ? [opts.kindPred] : [];
  const statement = (conjuncts: readonly string[]): string =>
    `await tx.delete(${t}).where(${allOf(conjuncts)}).returning({ id: ${t}.id })`;
  const write = {
    local: "deleted",
    statement: statement([...named, drizzleAtVersion(tableName), ...kind]),
    matchedNone: "deleted.length === 0",
  };
  return [
    `  async #delete(id: ${opts.idType}${tenantOfDelete(agg, ctx).param}, expected: number): Promise<void> {`,
    ...(observe?.before ?? []),
    ...onHandle(observe, [
      rootUpdateLine("    ", write, !refusesLostSave(agg)),
      ...unmatchedWrite(agg, ctx, {
        indent: "    ",
        write,
        again: statement([...named, ...kind]),
        now: drizzleVersionNow(agg, ctx, tableName, "delete"),
        of: "delete",
      }),
    ]),
    `  }`,
  ];
}
