// The MikroORM guarded write of an aggregate with save-time preconditions:
// `nativeUpdate` / `nativeDelete` whose WHERE carries the predicate as a
// `raw()` fragment, raising the declared error when no row matched.

import { savesByVersion } from "../../../ir/enrich/version-check.js";
import { refusesAlways, savePreconditionTokenField } from "../../../ir/plan/index.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../../ir/types/loom-ir.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { rootUpdateLine } from "../child-rows.js";
import {
  deleteReadsWriter,
  EXPECTED_PARAM,
  expectedLocalLine,
  failureLines,
  writeGuard,
} from "../save-precondition-repo.js";
import { mikroPrecondition, storedColumn } from "../save-precondition-sql.js";
import {
  expectedVersionOf,
  STORED_AT,
  savedVersionOnInsert,
  savedVersionOnUpdate,
  staleDeleteLines,
  staleVersionLines,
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
    updateSet: string;
  },
): string[] {
  const host = { stored: storedColumn, writer: "aggregate" };
  const guard = writeGuard(agg, "update", host);
  const stored = mikroStoredRow(agg, ctx, "aggregate");
  const versioned = savesByVersion(agg);
  // Where every update is refused, the declared error is the answer whatever the version.
  const refused = refusesAlways(agg, "update");
  const where = `${stored}${versioned && !refused ? `, ${AT_VERSION}` : ""}${guard ? `, ${mikroPrecondition(guard)}` : ""}`;
  const root = mikroRootUpdate(opts.row, where, opts.updateSet);
  // The save's statements are scoped by the row's id and the predicate alone,
  // so they bypass the read scope: an aggregate the caller loaded `ignoring` a
  // filter must still be savable.
  /** Reads the row the UPDATE is for, as the drizzle twin does (`savePreconditionGuardedWrite`). */
  const stillThere = (indent: string): string[] => [
    `${indent}const storedRow = await em.findOne(${opts.tableRow}, { ${stored} }, { filters: false, disableIdentityMap: true });`,
    rowLost(indent, "storedRow === null", agg, ctx),
  ];
  return [
    ...expectedLocalLine(agg, "aggregate", "    "),
    `    if (isNew) {`,
    `      await em.insert(${opts.row}, ${opts.insertValues});`,
    ...(versioned ? [savedVersionOnInsert("      ")] : []),
    `    } else {`,
    ...(versioned ? [`      const ${STORED_AT} = ${expectedVersionOf(agg, "aggregate")};`] : []),
    // The runtime role has no UPDATE right on a table whose every update is refused
    // (`renderRuntimeGrants`).
    ...(refused ? stillThere("      ") : []),
    rootUpdateLine("      ", root),
    `      if (${root.matchedNone}) {`,
    ...(refused
      ? []
      : [
          ...stillThere("        "),
          ...staleVersionLines(
            agg,
            "update",
            "aggregate.id as string",
            `storedRow.${ROW_VERSION_FIELD}`,
            "        ",
          ),
        ]),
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
    ...(versioned ? [savedVersionOnUpdate("      ", STORED_AT)] : []),
    `    }`,
  ];
}

/** The property of a guarded write's `where` that asks for the version it expects. */
const AT_VERSION = `${ROW_VERSION_FIELD}: ${STORED_AT}`;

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
  const versioned = savesByVersion(agg);
  const param = `${versioned ? `, ${STORED_AT}: number` : ""}${token ? `, ${reads ? EXPECTED_PARAM : `_${EXPECTED_PARAM}`}?: number` : ""}`;
  const stored = mikroStoredRow(agg, ctx, "delete");
  const where = `{ ${stored}${versioned ? `, ${AT_VERSION}` : ""}${guard ? `, ${mikroPrecondition(guard)}` : ""} }`;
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
        ...staleDeleteLines(
          agg,
          `(await em.findOne(${opts.row}, { ${stored} }, { filters: false, disableIdentityMap: true }))?.${ROW_VERSION_FIELD}`,
        ),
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
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  opts: { idType: string; row: string; cleanup: readonly string[] },
): string[] {
  const where = `{ ${mikroStoredRow(agg, ctx, "delete")}, ...(expectedVersion === undefined ? {} : { rowVersion: expectedVersion }) }`;
  return [
    `  async #delete(id: ${opts.idType}${tenantOfDelete(agg, ctx).param}, expectedVersion?: number): Promise<void> {`,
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
