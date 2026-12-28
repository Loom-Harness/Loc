// The MikroORM guarded write of an aggregate with save-time preconditions:
// `nativeUpdate` / `nativeDelete` whose WHERE carries the predicate as a
// `raw()` fragment, raising the declared error when no row matched.

import { refusesAlways, savePreconditionTokenField } from "../../../ir/plan/index.js";
import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { deletedTenantParam, mikroRootTenant } from "../row-tenant.js";
import {
  deleteReadsWriter,
  EXPECTED_PARAM,
  expectedLocalLine,
  failureLines,
  writeGuard,
} from "../save-precondition-repo.js";
import { mikroPrecondition, storedColumn } from "../save-precondition-sql.js";
import { rowGone } from "../saved-version.js";
import { T } from "../ts-symbols.js";
import { deleteLines } from "./mikroorm-work.js";

/** The insert-or-guarded-update of a root row, as save-body lines on `em`.
 *  `row` is the entity class the UPDATE runs through (the concrete's), and
 *  `tableRow` the class of the table's owner (the existence probe's). */
export function mikroPreconditionGuardedWrite(
  agg: AggregateIR,
  opts: {
    row: string;
    tableRow: string;
    insertValues: string;
    updateSet: string;
  },
): string[] {
  const host = { stored: storedColumn, writer: "aggregate" };
  const guard = writeGuard(agg, "update", host);
  const where = `{ ${mikroRootTenant(agg, "save")}id: aggregate.id as string${guard ? `, ${mikroPrecondition(guard)}` : ""} }`;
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
    `      const existing = await em.findOne(${opts.tableRow}, { id: aggregate.id as string }, { filters: false${refusesAlways(agg, "update") ? "" : `, lockMode: ${T.LockMode}.PESSIMISTIC_WRITE`} });`,
    rowGone("      ", "existing === null", agg.name),
    `      const affected = await em.nativeUpdate(${opts.row}, ${where}, ${opts.updateSet}, { filters: false });`,
    `      if (affected === 0) {`,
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
    `    }`,
  ];
}

/** `delete(id)` of an aggregate with save-time preconditions.  `cleanup` is the
 *  child-row clearing that precedes the root delete, run on `em`. */
export function mikroPreconditionDeleteMethod(
  agg: AggregateIR,
  opts: { idType: string; row: string; cleanup: readonly string[] },
): string[] {
  const reads = deleteReadsWriter(agg);
  const host = { stored: storedColumn, writer: "writer" };
  const guard = writeGuard(agg, "delete", host);
  const token = savePreconditionTokenField(agg);
  const param = token ? `, ${reads ? EXPECTED_PARAM : `_${EXPECTED_PARAM}`}?: number` : "";
  const where = `{ ${mikroRootTenant(agg, "delete")}id: id as string${guard ? `, ${mikroPrecondition(guard)}` : ""} }`;
  return [
    `  async #delete(id: ${opts.idType}${deletedTenantParam(agg)}${param}): Promise<void> {`,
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

/** `delete(id, expectedVersion?)` of a row-versioned aggregate (the drizzle
 *  twin is `rowVersionDeleteMethod`).  The root goes first, so a conflict
 *  leaves the child rows of `cleanup` untouched. */
export function mikroRowVersionDeleteMethod(
  agg: AggregateIR,
  opts: { idType: string; row: string; cleanup: readonly string[] },
): string[] {
  const where = `{ ${mikroRootTenant(agg, "delete")}id: id as string, ...(expectedVersion === undefined ? {} : { rowVersion: expectedVersion }) }`;
  return [
    `  async #delete(id: ${opts.idType}${deletedTenantParam(agg)}, expectedVersion?: number): Promise<void> {`,
    ...deleteLines(
      [
        `    const deleted = await em.nativeDelete(${opts.row}, ${where}, { filters: false });`,
        `    if (expectedVersion !== undefined && deleted === 0) {`,
        `      throw new ${T.ConcurrencyError}("${agg.name}", id as string);`,
        `    }`,
      ],
      opts.cleanup,
    ),
    `  }`,
  ];
}
