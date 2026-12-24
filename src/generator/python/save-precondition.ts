// The Python spelling of an aggregate's guarded write (save-time preconditions,
// `src/ir/plan/save-preconditions.ts`; shared decisions in
// `src/generator/_persistence/save-precondition-sql.ts`).
//
// A Python repository writes with an upsert, whose conflict branch cannot carry
// a caller-supplied predicate and still tell "no such row" from "predicate
// failed".  The guard is therefore a statement of its own, in the SAME
// transaction as the write: a no-op `UPDATE … SET id = id WHERE id = :id AND
// <predicate>` that locks the row it matches until the transaction ends.  Zero
// rows on a row that exists means the stored row no longer satisfies the
// predicate, and the declared error is raised before anything is written; one
// row means the predicate held and the row stays locked, so the write that
// follows is atomic with the check.  A delete takes the same lock-and-check
// ahead of its child-row deletes.
//
// The writer's value of a field is the instance's value BEFORE the persist-time
// `stamp onUpdate` runs: the aggregate's `_stamp_on_update` snapshots itself
// (`_save_writer`) as its first act, and the guard reads that snapshot.

import { savePreconditionTokenField } from "../../ir/plan/index.js";
import type { SaveWrite } from "../../ir/plan/save-preconditions.js";
import type {
  AggregateIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FieldIR,
} from "../../ir/types/loom-ir.js";
import { lines } from "../../util/code-builder.js";
import { pyRef } from "../_imports/python.js";
import {
  type SavePreconditionHost,
  type SavePreconditionLeaves,
  type SavePreconditionSql,
  saveFailureSteps,
  savePreconditionErrors,
  savePreconditionSql,
  savePreconditionWriterFields,
  spellBinds,
  storedColumnName,
} from "../_persistence/save-precondition-sql.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { qIdent } from "../sql-pg.js";
import { instanceVar } from "./instance-names.js";
import { PYM } from "./layout.js";
import { hasStamp } from "./stamp-call.js";

const N = DOMAIN_NAMES.python;
const sa = (name: string): string => pyRef("sqlalchemy", name);
const X = {
  update: sa("update"),
  select: sa("select"),
  func: sa("func"),
  text: sa("text"),
  SavePreconditionError: pyRef(PYM.errors, "SavePreconditionError"),
} as const;

/** The local holding the token field's writer value. */
const EXPECTED_LOCAL = "__expected";

/** The attribute the aggregate snapshots itself into before a persist-time stamp. */
export const SAVE_WRITER_ATTR = "_save_writer";

/** True when a repository write of `agg` takes the version the client named:
 *  some precondition compares a `token` field against the stored row. */
export function takesExpectedVersion(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
): boolean {
  return savePreconditionTokenField(agg) !== undefined;
}

/** True when the aggregate must remember its pre-stamp values: a guarded update
 *  reads a writer field and an `onUpdate` stamp may rewrite one before save. */
export function capturesSaveWriter(
  agg: Pick<AggregateIR, "fields" | "savePreconditions" | "contextStamps">,
): boolean {
  return savePreconditionWriterFields(agg, "update").length > 0 && hasStamp(agg, "update");
}

/** What a guarded repository needs from its builder. */
export interface PyGuardCtx {
  agg: EnrichedAggregateIR;
  ctx: EnrichedBoundedContextIR;
  /** The SQLAlchemy row class expression of the aggregate's table. */
  row: string;
  /** The aggregate class expression. */
  aggClass: string;
  /** The id type annotation of `delete`. */
  idType: string;
  /** The TPH `kind` value scoping the row, when the table is shared. */
  kind?: string | null;
  /** The bound value of `field`'s persisted form, read as `access`. */
  persisted(field: FieldIR, access: string): string;
}

function leavesFor(g: PyGuardCtx): SavePreconditionLeaves {
  return {
    prop: (name) => N.prop(name),
    stringBind: (value) => JSON.stringify(value),
    writerBind: (field, access) => g.persisted(field, access),
  };
}

function hostFor(writer: string): SavePreconditionHost {
  return {
    stored: (field) => qIdent(storedColumnName(field)),
    writer,
    token: EXPECTED_LOCAL,
  };
}

/** The `text(...)` clause of one rendered predicate, its bound values named
 *  `:_pc<n>`. */
function clause(sql: SavePreconditionSql): string {
  const text = `${X.text}(${JSON.stringify(spellBinds(sql, (i) => `:_pc${i}`))})`;
  if (sql.binds.length === 0) return text;
  return `${text}.bindparams(${sql.binds.map((b, i) => `_pc${i}=${b}`).join(", ")})`;
}

/** The delete parameters a guarded `delete` takes beyond the id: the loaded
 *  aggregate when a precondition reads a writer field, and the client's
 *  `If-Match` echo when one reads a token. */
export function deleteGuardParams(agg: AggregateIR): { loaded: boolean; expected: boolean } {
  if (savePreconditionErrors(agg, "delete").length === 0) return { loaded: false, expected: false };
  return {
    loaded: savePreconditionWriterFields(agg, "delete").length > 0,
    expected: takesExpectedVersion(agg),
  };
}

/** The `_guard_update` / `_guard_delete` method of the aggregate's repository,
 *  or none when `write` is unguarded.  It raises the declared error when the
 *  stored row exists and no longer satisfies the preconditions; a row not stored
 *  yet (an insert) is never guarded. */
export function guardMethodLines(g: PyGuardCtx, write: SaveWrite): string[] {
  const { agg, row } = g;
  const leaves = leavesFor(g);
  const isUpdate = write === "update";
  const snapshot = isUpdate && capturesSaveWriter(agg);
  const self = instanceVar(agg);
  const writer = isUpdate ? (snapshot ? "__writer" : self) : "__writer";
  const host = hostFor(writer);
  const guard = savePreconditionSql(agg, write, host, leaves);
  if (!guard) return [];
  const token = savePreconditionTokenField(agg);
  const idExpr = isUpdate ? `${self}.id` : "id";
  const kindScope = g.kind ? `${row}.kind == ${JSON.stringify(g.kind)}, ` : "";
  const readsWriter = savePreconditionWriterFields(agg, write).length > 0;
  const params = isUpdate
    ? [`${self}: ${g.aggClass}`, ...(token ? ["expected_version: int | None"] : [])]
    : [
        `id: ${g.idType}`,
        ...(readsWriter ? [`loaded: ${g.aggClass} | None`] : []),
        ...(token ? ["expected_version: int | None"] : []),
      ];
  const raise = (error: string): string =>
    `raise ${X.SavePreconditionError}(${JSON.stringify(error)}, ${JSON.stringify(agg.name)}, ${idExpr})`;
  const steps = saveFailureSteps(agg, write).flatMap((step) => {
    if (!step.probe) return [`        ${raise(step.error)}`];
    const probe = savePreconditionSql(agg, write, host, leaves, step.probe)!;
    return [
      `        __probe = await self._session.execute(`,
      `            ${X.select}(${X.func}.count()).select_from(${row}).where(${row}.id == ${idExpr}, ${kindScope}${clause(probe)})`,
      `        )`,
      `        if not __probe.scalar_one():`,
      `            ${raise(step.error)}`,
    ];
  });
  return lines(
    `    async def _guard_${write}(self, ${params.join(", ")}) -> None:`,
    snapshot
      ? `        __writer = ${self}.${SAVE_WRITER_ATTR} or ${self}`
      : readsWriter && !isUpdate
        ? `        __writer = loaded if loaded is not None else await self.get_by_id(id)`
        : null,
    snapshot ? `        ${self}.${SAVE_WRITER_ATTR} = None` : null,
    token
      ? `        ${EXPECTED_LOCAL} = expected_version if expected_version is not None else ${writer}.${N.prop(token.name)}`
      : null,
    `        __held = await self._session.execute(`,
    `            ${X.update}(${row})`,
    `            .where(${row}.id == ${idExpr}, ${kindScope}${clause(guard)})`,
    `            .values(id=${row}.id)`,
    `            .returning(${row}.id)`,
    `            .execution_options(synchronize_session=False)`,
    `        )`,
    `        if __held.first() is not None:`,
    `            return`,
    `        __stored = await self._session.execute(${X.select}(${row}.id).where(${row}.id == ${idExpr}))`,
    `        if __stored.first() is None:`,
    `            return`,
    ...steps,
    ``,
  ).split("\n");
}
