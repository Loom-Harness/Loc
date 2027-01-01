// The version a save expects its row at, and the one it leaves.
//
//   const expected = expectedVersion ?? loadedVersion(aggregate);   // `If-Match`, else the load
//   … UPDATE … SET row_version = expected + 1 WHERE id = … AND row_version = expected …
//   atVersion(aggregate, savedVersion);
//
// One check for every aggregate with a row, in every saving shape of both adapters.  The
// version travels beside the instance (`kit/node/platform/gate.ts`) and is no member of it,
// so nothing that reads the instance can show it.  `is optimisticallyConcurrent` adds the
// member `rowVersion`, which the client sees and sends back; a save keeps the two in step.
//
// The instance takes its new version once the write, and its whole transaction or savepoint,
// has succeeded, so an undone save leaves it as it was.  Its next save in the same request
// then expects the version this one left.

import { countsRowVersion, rowVersionGuarded } from "../../ir/enrich/version-check.js";
import type { AggregateIR, BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../util/row-version.js";
import type { RootUpdate } from "./child-rows.js";
import { allOf, drizzleStoredRow, mikroStoredRow, namesTenant } from "./stored-row.js";
import { T } from "./ts-symbols.js";
import { tsNotFoundThrow } from "./wire-policy-ts.js";

/** The parameter that takes the client's `If-Match`, with its leading comma: of an
 *  aggregate whose client sees the version. */
export const clientVersionParam = (agg: AggregateIR): string =>
  rowVersionGuarded(agg) ? ", expectedVersion?: number" : "";

/** Binds the version an UPDATE expects to `local`. */
export const expectedVersionLine = (agg: AggregateIR, indent: string, local = "expected"): string =>
  `${indent}${refusesLostSave(agg) || local !== "expected" ? "const" : "let"} ${local} = ${rowVersionGuarded(agg) ? "expectedVersion ?? " : ""}${T.loadedVersion}(aggregate);`;

/** Declared before the save's write block: an insert leaves its row at 1. */
export const savedVersionDecl = (indent: string): string => `${indent}let savedVersion = 1;`;

/** Recorded once the guarded update has found its row. */
export const savedVersionOnUpdate = (indent: string, local = "expected"): string =>
  `${indent}savedVersion = ${local} + 1;`;

/** True when `agg` has the member `rowVersion`, which then follows the row's version.  One with
 *  save-time preconditions has it too, though its routes take no `If-Match`. */
export const showsVersion = (agg: AggregateIR): boolean =>
  countsRowVersion(agg) &&
  agg.fields.some((f) => f.name === ROW_VERSION_FIELD && f.access === "token");

/** Applied once the write (and its transaction) has succeeded. */
export const applySavedVersion = (agg: AggregateIR, indent: string): string =>
  [
    `${indent}${T.atVersion}(aggregate, savedVersion);`,
    ...(showsVersion(agg) ? [`${indent}aggregate._applyVersion(savedVersion);`] : []),
  ].join("\n");

/** The refusal of a lost check.  A client that holds the version has to load the row again;
 *  one that does not can send the same request again. */
export const lostCheck = (agg: AggregateIR, id: string): string =>
  `throw new ${rowVersionGuarded(agg) ? T.ConcurrencyError : T.LostRow}("${agg.name}", ${id});`;

/** Whether a save or a delete of `agg` is refused where another request has saved its row since
 *  it was loaded.  THE switch: every write of both adapters asks here.  Where it is off, the
 *  write goes on at the version the row has, and the last one wins. */
export const refusesLostSave = (agg: AggregateIR): boolean => rowVersionGuarded(agg);

/** `now` of a row this write has just changed, which is there. */
const ofRowWritten = (now: string): string =>
  now.replace(`?.${ROW_VERSION_FIELD}`, `!.${ROW_VERSION_FIELD}`);

/** What a write does that matched no row.  Where a lost check is refused (`refusesLostSave`):
 *
 *  - The row is there at another version: another request saved it, and the check is lost.
 *  - It is there at the version expected, so what refused the write is the database's row
 *    security or the row's kind: for this caller there is no such row to write (404).
 *  - It is gone.  One of a tenant may have moved to another as well, so its write is a lost
 *    check; any other was deleted, and a save answers as a load of it does.  A delete then
 *    has nothing left to do.
 *
 *  Elsewhere the write runs again whatever the version (`again`).  The version is read after
 *  that, under the lock the write took: reading it first with `FOR UPDATE` would wait for
 *  every request that holds a foreign key to the row, and two of those deadlock. */
export function unmatchedWrite(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  at: {
    indent: string;
    write: RootUpdate;
    /** The statement of the write without the version. */
    again: string;
    /** The version the row has. */
    now: string;
    of: "aggregate" | "delete";
  },
): string[] {
  const { indent: i, write, again, now, of } = at;
  const id = of === "aggregate" ? "aggregate.id as string" : "id as string";
  const lost = lostCheck(agg, id);
  const absent = tsNotFoundThrow(agg.name, id);
  const gone =
    rowVersionGuarded(agg) || namesTenant(agg, ctx)
      ? lost
      : of === "aggregate"
        ? absent
        : undefined;
  if (!refusesLostSave(agg))
    return [
      `${i}if (${write.matchedNone}) {`,
      `${i}  ${write.local} = ${again};`,
      ...(gone === undefined ? [] : [`${i}  if (${write.matchedNone}) ${gone}`]),
      ...(of === "aggregate" ? [`${i}  expected = ${ofRowWritten(now)} - 1;`] : []),
      `${i}}`,
    ];
  return [
    `${i}if (${write.matchedNone}) {`,
    `${i}  const now = ${now};`,
    `${i}  if (now === expected) ${absent}`,
    ...(gone === lost
      ? [`${i}  ${lost}`]
      : [
          ...(gone === undefined ? [] : [`${i}  if (now === undefined) ${gone}`]),
          `${i}  ${gone === undefined ? "if (now !== undefined) " : ""}${lost}`,
        ]),
    `${i}}`,
  ];
}

/** The local that holds the version a write with save-time preconditions expects, beside the
 *  `expected` of a precondition's own token. */
export const STORED_AT = "storedAt";

/** The line that binds it in a save, which holds the lock of its row: the version the row was
 *  loaded at, or the one `held` has where a lost check is not refused. */
export const storedAtLines = (
  agg: AggregateIR,
  indent: string,
  held: string,
  /** Every update is refused by a declared error, which is the answer whatever the version. */
  refused: boolean,
): string[] =>
  refusesLostSave(agg) && !refused
    ? [
        expectedVersionLine(agg, indent, STORED_AT),
        `${indent}if (${held} !== ${STORED_AT}) ${lostCheck(agg, "aggregate.id as string")}`,
      ]
    : [`${indent}const ${STORED_AT} = ${held};`];

/** The same inside the `if` of a delete whose preconditions are asked next. */
export const unmatchedGuardedDelete = (agg: EnrichedAggregateIR, now: string): string[] =>
  refusesLostSave(agg)
    ? [
        `      const now = ${now};`,
        `      if (now !== undefined && now !== ${STORED_AT}) ${lostCheck(agg, "id as string")}`,
      ]
    : [];

/** The version the row of `aggregate`, or of `id` in `#delete`, has now, on Drizzle. */
export function drizzleVersionNow(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  tableName: string,
  of: "aggregate" | "delete",
): string {
  const t = `${T.schema}.${tableName}`;
  return `(await tx.select({ ${ROW_VERSION_FIELD}: ${t}.${ROW_VERSION_FIELD} }).from(${t}).where(${allOf(drizzleStoredRow(agg, ctx, t, of))}))[0]?.${ROW_VERSION_FIELD}`;
}

/** The same on MikroORM, past what its manager remembers of the row. */
export const mikroVersionNow = (
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  row: string,
  of: "aggregate" | "delete",
): string =>
  `(await em.findOne(${row}, { ${mikroStoredRow(agg, ctx, of)} }, { filters: false, disableIdentityMap: true }))?.${ROW_VERSION_FIELD}`;

/** The conjunct of an UPDATE or a DELETE on Drizzle that asks for the version. */
export const drizzleAtVersion = (tableName: string, expected = "expected"): string =>
  `${T.eq}(${T.schema}.${tableName}.${ROW_VERSION_FIELD}, ${expected})`;

/** The property of a MikroORM `where` that does. */
export const mikroAtVersion = (expected = "expected"): string =>
  `${ROW_VERSION_FIELD}: ${expected}`;

/** The version after one more save, where the write does not know the one before. */
export const drizzleRaisedVersion = (tableName: string): string =>
  `${T.sql}\`\${${T.schema}.${tableName}.${ROW_VERSION_FIELD}} + 1\``;
export const mikroRaisedVersion = (): string => `${T.raw}('"${ROW_VERSION_COLUMN}" + 1')`;
