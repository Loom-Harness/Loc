// The in-memory half of a row-version-guarded save (`rowVersionGuarded`).
//
// Every TypeScript save shape (drizzle relational / embedded / document, and
// their MikroORM twins) writes `version: 1` on the insert branch and
// `version: expected + 1` on the guarded update.  The saved instance must then
// carry the version its row now holds — a handle read after its save
// (`a.version` later in a body, the audited `after` snapshot, the response) or
// saved a second time must not see the version it was loaded at.  The domain
// root exposes `_applyVersion` for exactly this (emit/aggregate.ts).
//
// The counter is recorded where each branch writes it and applied only once
// the write — and, for the transactional shapes, its whole transaction — has
// succeeded, so a rolled-back save leaves the instance untouched.  .NET and
// java advance their instance the same way.

import { savesByVersion } from "../../ir/enrich/version-check.js";
import { savePreconditionTokenField, savePreconditionTokenFields } from "../../ir/plan/index.js";
import type { SaveWrite } from "../../ir/plan/save-preconditions.js";
import type { AggregateIR } from "../../ir/types/loom-ir.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { EXPECTED_PARAM, expectedParam } from "./save-precondition-repo.js";
import { T } from "./ts-symbols.js";

/** Declared before the save's write block. */
export function savedVersionDecl(indent: string): string {
  return `${indent}let savedVersion = aggregate.${ROW_VERSION_FIELD};`;
}

/** Recorded right after the insert branch's write. */
export function savedVersionOnInsert(indent: string): string {
  return `${indent}savedVersion = 1;`;
}

/** Recorded right after the guarded update's zero-rows check. */
export function savedVersionOnUpdate(indent: string, expected = "expected"): string {
  return `${indent}savedVersion = ${expected} + 1;`;
}

/** Applied once the write (and its transaction) has succeeded. */
export function applySavedVersion(indent: string): string {
  return `${indent}aggregate._applyVersion(savedVersion);`;
}

/** The local that holds the version a write with save-time preconditions expects, beside
 *  the `expected` of a precondition's own token. */
export const STORED_AT = "storedAt";

/** The parameter of a save that takes the client's `If-Match`, with its leading comma. */
export const clientVersionParam = (agg: AggregateIR): string =>
  expectedParam(agg) || (savesByVersion(agg) ? `, ${EXPECTED_PARAM}?: number` : "");

/** The version a write of `row` expects: the client's, where its `If-Match` names the version of
 *  the row and not another token, else the one `row` was loaded at. */
export function expectedVersionOf(agg: AggregateIR, row: string): string {
  const token = savePreconditionTokenField(agg);
  const loaded = `${row}.${ROW_VERSION_FIELD}`;
  return token === undefined || token.name === ROW_VERSION_FIELD
    ? `${EXPECTED_PARAM} ?? ${loaded}`
    : loaded;
}

/** Whether a precondition of `write` compares the version itself. */
const comparesVersion = (agg: AggregateIR, write: SaveWrite): boolean =>
  savePreconditionTokenFields(agg, write).some((f) => f.name === ROW_VERSION_FIELD);

/** The refusal of a `write` that matched no row, where `now` is the version the row has: another
 *  request has saved it since.  A precondition that compares the version itself declares the
 *  error, so none is raised ahead of it. */
export const staleVersionLines = (
  agg: AggregateIR,
  write: SaveWrite,
  id: string,
  now: string,
  indent: string,
): string[] =>
  savesByVersion(agg) && !comparesVersion(agg, write)
    ? [
        `${indent}if (${now} !== ${STORED_AT}) throw new ${T.ConcurrencyError}("${agg.name}", ${id});`,
      ]
    : [];

/** The same of a delete, which reads the version the row has by `now`; a row that is gone has
 *  none. */
export const staleDeleteLines = (agg: AggregateIR, now: string): string[] => {
  const refusal = staleVersionLines(agg, "delete", "id as string", "storedVersion", "      ");
  return refusal.length === 0 ? [] : [`      const storedVersion = ${now};`, ...refusal];
};
