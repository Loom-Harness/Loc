// The EF Core spelling of an aggregate's guarded write (save-time
// preconditions, `src/ir/plan/save-preconditions.ts`).
//
// EF writes a tracked entity with its own `UPDATE … WHERE id = @id`, which
// carries no caller-supplied predicate.  The guard is therefore a statement of
// its own in the SAME transaction as the write: a no-op `UPDATE … SET id = id
// WHERE id = @id AND <predicate>` that locks the row it matches until the
// transaction ends.  Zero affected rows means the stored row no longer
// satisfies the predicate and the declared error is raised before anything is
// written; one row means the predicate held and the row stays locked, so the
// `SaveChanges` that follows is atomic with the check.  The writer's value of a
// field is read off the aggregate BEFORE `SaveChanges` runs, hence before the
// `AuditableInterceptor` stamps it.

import type { SaveWrite } from "../../../ir/plan/save-preconditions.js";
import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import {
  failureLines,
  type SavePreconditionHost,
  type SavePreconditionSql,
  savePreconditionSql,
  spellBinds,
  storedColumnName,
  tokenExpectedExpr,
} from "../save-precondition-sql.js";

/** The local holding the token field's writer value. */
const EXPECTED_LOCAL = "__expected";

/** The transaction the guard and the write share: opened here unless the unit
 *  of work already holds one. */
export const EF_GUARD_TX =
  "await using var __guardTx = _db.Database.CurrentTransaction is null ? await _db.Database.BeginTransactionAsync(cancellationToken) : null;";

/** Commits the transaction `EF_GUARD_TX` opened (nothing when enlisted). */
export const EF_GUARD_COMMIT =
  "if (__guardTx != null) await __guardTx.CommitAsync(cancellationToken);";

function hostFor(writer: string): SavePreconditionHost {
  return { stored: (field) => `"${storedColumnName(field)}"`, writer, token: EXPECTED_LOCAL };
}

/** The C# expression running one rendered guard against the row `idExpr`: the
 *  affected-row count of the lock-and-check statement. */
function probeExpr(guard: SavePreconditionSql, idExpr: string): string {
  const tail = ` SET "id" = "id" WHERE "id" = {0} AND (${spellBinds(guard, (i) => `{${i + 1}}`)})`;
  const args = [idExpr, ...guard.binds].map((b) => `(object?)(${b}) ?? DBNull.Value`);
  return `_db.Database.ExecuteSqlRawAsync("UPDATE " + __table + ${JSON.stringify(tail)}, new object[] { ${args.join(", ")} }, cancellationToken)`;
}

/** The lines of one guarded write — resolve the entity's table, evaluate the
 *  guard, raise the declared error when no row matched — for the aggregate held
 *  in `writer`.  Empty when `write` is unguarded. */
export function efGuardLines(
  agg: AggregateIR,
  write: SaveWrite,
  writer: string,
  indent: string,
): string[] {
  const host = hostFor(writer);
  const guard = savePreconditionSql(agg, write, host);
  if (!guard) return [];
  const token = tokenExpectedExpr(agg, writer);
  const id = `${writer}.Id.Value`;
  // The statement's table is the entity's own mapping, never request input, so
  // the analyzer's concatenation warning (an error under /warnaserror) does not
  // apply; every value rides a `{n}` parameter.
  return [
    "#pragma warning disable EF1003",
    `${indent}var __et = _db.Model.FindEntityType(typeof(${agg.name}))!;`,
    `${indent}var __table = (__et.GetSchema() is { } __schema ? "\\"" + __schema + "\\"." : "") + "\\"" + __et.GetTableName() + "\\"";`,
    ...(token ? [`${indent}var ${EXPECTED_LOCAL} = ${token};`] : []),
    `${indent}if (await ${probeExpr(guard, id)} == 0)`,
    `${indent}{`,
    ...failureLines(agg, write, id, `${indent}    `, host, (g) => `await ${probeExpr(g, id)} > 0`),
    `${indent}}`,
    "#pragma warning restore EF1003",
  ];
}
