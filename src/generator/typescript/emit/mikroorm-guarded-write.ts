// The MikroORM guarded write of an aggregate with save-time preconditions:
// `nativeUpdate` / `nativeDelete` whose WHERE carries the predicate as a
// `raw()` fragment, raising the declared error when no row matched.

import { refusesAlways, savePreconditionTokenField } from "../../../ir/plan/index.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../../ir/types/loom-ir.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { keptAtLines, rootUpdateLine } from "../child-rows.js";
import {
  deleteReadsWriter,
  EXPECTED_PARAM,
  expectedLocalLine,
  failureLines,
  writeGuard,
} from "../save-precondition-repo.js";
import { mikroPrecondition, storedColumn } from "../save-precondition-sql.js";
import {
  expectedVersionLine,
  mikroAtVersion,
  mikroRaisedVersion,
  mikroVersionNow,
  refusesLostSave,
  STORED_AT,
  savedVersionOnUpdate,
  storedAtLines,
  unmatchedGuardedDelete,
  unmatchedWrite,
} from "../saved-version.js";
import { mikroRootUpdate, mikroStoredRow, rowLost, tenantOfDelete } from "../stored-row.js";
import { T } from "../ts-symbols.js";
import { deleteLines } from "./mikroorm-work.js";

/** The insert-or-guarded-update of a root row, as save-body lines on `em`.
 *  `row` is the entity class the UPDATE runs through (the concrete's), and
 *  `tableRow` the class of the table's owner (the existence probe's). */
export function mikroPreconditionGuardedWrite(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  opts: {
    row: string;
    tableRow: string;
    insertValues: string;
    updateSet: (rowVersion: string) => string;
    /** The rows below the root are in tables of their own. */
    keepsRows: boolean;
  },
): string[] {
  const { keepsRows } = opts;
  const host = { stored: storedColumn, writer: "aggregate" };
  const guard = writeGuard(agg, "update", host);
  const stored = mikroStoredRow(agg, ctx, "aggregate");
  const root = mikroRootUpdate(
    opts.row,
    `${stored}${guard ? `, ${mikroPrecondition(guard)}` : ""}`,
    opts.updateSet(`${STORED_AT} + 1`),
  );
  // Where every update is refused, the declared error is the answer whatever the version.
  const refused = refusesAlways(agg, "update");
  return [
    ...expectedLocalLine(agg, "aggregate", "    "),
    `    if (isNew) {`,
    `      await em.insert(${opts.row}, ${opts.insertValues});`,
    `    } else {`,
    // The save's statements are scoped by the row's id and the predicate alone,
    // so they bypass the read scope: an aggregate the caller loaded `ignoring` a
    // filter must still be savable, and a soft-deleted row must still be found
    // as existing (else the save would INSERT a duplicate key).
    // Locked, so a row that is there stays until the guarded update: finding
    // nothing then means the precondition failed, not that the row went.  Where
    // every update is refused there is nothing to tell apart, and the lock would
    // need the UPDATE right the runtime role loses on such a table
    // (`renderRuntimeGrants`).
    `      const existing = await em.findOne(${opts.tableRow}, { ${stored} }, { filters: false, disableIdentityMap: true${refused ? "" : `, lockMode: ${T.LockMode}.PESSIMISTIC_WRITE`} });`,
    rowLost("      ", "existing === null", agg, ctx),
    ...storedAtLines(agg, "      ", `existing.${ROW_VERSION_FIELD}`, refused),
    rootUpdateLine("      ", root),
    `      if (${root.matchedNone}) {`,
    ...failureLines(
      agg,
      "update",
      "aggregate.id as string",
      "        ",
      host,
      (g) =>
        `(await em.count(${opts.row}, { id: aggregate.id as string, ${mikroPrecondition(g)} }, { filters: false })) > 0`,
    ),
    `      }`,
    savedVersionOnUpdate("      ", STORED_AT),
    ...(keepsRows ? keptAtLines(agg, ctx, "      ", STORED_AT) : []),
    `    }`,
  ];
}

/** `delete(id)` of an aggregate with save-time preconditions.  `cleanup` is the
 *  child-row clearing that precedes the root delete, run on `em`. */
export function mikroPreconditionDeleteMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  opts: { idType: string; row: string; cleanup: readonly string[] },
): string[] {
  const reads = deleteReadsWriter(agg);
  const host = { stored: storedColumn, writer: "writer" };
  const guard = writeGuard(agg, "delete", host);
  const token = savePreconditionTokenField(agg);
  const param = `${refusesLostSave(agg) ? `, ${STORED_AT}: number` : ""}${token ? `, ${reads ? EXPECTED_PARAM : `_${EXPECTED_PARAM}`}?: number` : ""}`;
  const where = `{ ${mikroStoredRow(agg, ctx, "delete")}${refusesLostSave(agg) ? `, ${mikroAtVersion(STORED_AT)}` : ""}${guard ? `, ${mikroPrecondition(guard)}` : ""} }`;
  return [
    `  async #delete(id: ${opts.idType}${tenantOfDelete(agg, ctx).param}${param}): Promise<void> {`,
    ...(reads
      ? [
          `    const writer = await this.findById(id);`,
          `    if (!writer) return;`,
          ...expectedLocalLine(agg, "writer", "    "),
        ]
      : []),
    ...deleteLines(
      [
        // The guarded DELETE runs first: a failed precondition leaves the child rows
        // (cleared only after the root matched) untouched.
        `    const deleted = await em.nativeDelete(${opts.row}, ${where}, { filters: false });`,
        `    if (deleted === 0) {`,
        ...unmatchedGuardedDelete(agg, mikroVersionNow(agg, ctx, opts.row, "delete")),
        ...failureLines(
          agg,
          "delete",
          "id as string",
          "      ",
          host,
          (g) =>
            `(await em.count(${opts.row}, { id: id as string, ${mikroPrecondition(g)} }, { filters: false })) > 0`,
        ),
        `    }`,
      ],
      opts.cleanup,
    ),
    `  }`,
  ];
}

/** `delete(id, expected)` (the drizzle
 *  twin is `rowVersionDeleteMethod`).  The root goes first, so a conflict
 *  leaves the child rows of `cleanup` untouched. */
export function mikroRowVersionDeleteMethod(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  opts: { idType: string; row: string; cleanup: readonly string[] },
): string[] {
  const named = mikroStoredRow(agg, ctx, "delete");
  const statement = (where: string): string =>
    `await em.nativeDelete(${opts.row}, { ${where} }, { filters: false })`;
  const write = {
    local: "deleted",
    statement: statement(`${named}, ${mikroAtVersion()}`),
    matchedNone: "deleted === 0",
  };
  return [
    `  async #delete(id: ${opts.idType}${tenantOfDelete(agg, ctx).param}, expected: number): Promise<void> {`,
    ...deleteLines(
      [
        rootUpdateLine("    ", write, !refusesLostSave(agg)),
        ...unmatchedWrite(agg, ctx, {
          indent: "    ",
          write,
          again: statement(named),
          now: mikroVersionNow(agg, ctx, opts.row, "delete"),
          of: "delete",
        }),
      ],
      opts.cleanup,
    ),
    `  }`,
  ];
}

/** The UPDATE of a stored root on `em`, at the version it expects. */
export function mikroVersionedUpdate(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: { row: string; updateSet: (rowVersion: string) => string; keepsRows?: boolean },
): string[] {
  const indent = "      ";
  const named = mikroStoredRow(agg, ctx, "aggregate");
  const root = mikroRootUpdate(
    at.row,
    `${named}, ${mikroAtVersion()}`,
    at.updateSet("expected + 1"),
  );
  return [
    expectedVersionLine(agg, indent),
    // The save's statements are scoped by the row's id and version alone, so they bypass the
    // read scope: an aggregate the caller loaded `ignoring` a filter must still be savable.
    rootUpdateLine(indent, root, !refusesLostSave(agg)),
    ...unmatchedWrite(agg, ctx, {
      indent,
      write: root,
      again: mikroRootUpdate(at.row, named, at.updateSet(mikroRaisedVersion())).statement,
      now: mikroVersionNow(agg, ctx, at.row, "aggregate"),
      of: "aggregate",
    }),
    savedVersionOnUpdate(indent),
    ...(at.keepsRows ? keptAtLines(agg, ctx, indent) : []),
  ];
}
