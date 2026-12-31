// Write-time reference admission on the SQLAlchemy repository's save
// (docs/tenancy.md → "Reference admission"; the decision lives in
// `src/ir/plan/ref-scope.ts`).
//
// At the head of `save`, before the row is written, every reference the plan
// marks `row-tenant` is probed against its target table.
// The target's own tenant restriction is not spelled in the probe: the
// read-scope hook (`app/host/read_scope.py`) adds it to every ORM select, so the
// probe resolves in exactly the rows the target's reads serve — the
// `tenantOwned` floor and any row rules — under the principal's
// operating organization.  A reference that does not resolve raises an
// `IntegrityError` whose driver error carries Postgres' `foreign_key_violation`
// SQLSTATE, so the app-wide integrity handler answers it exactly as it answers
// a reference to a row that does not exist: a foreign tenant's row is
// indistinguishable from a missing one.

import { admittedFieldReferences, type FieldReference } from "../../ir/plan/ref-scope.js";
import type { AggregateIR, BoundedContextIR } from "../../ir/types/loom-ir.js";
import { tableOwnerName } from "../../ir/util/inheritance.js";
import { pythonIdent, snake } from "../../util/naming.js";
import { pyRef } from "../_imports/python.js";
import { PG_FOREIGN_KEY_VIOLATION } from "../_persistence/pg-sqlstate.js";
import { instanceVar, localNamed } from "./instance-names.js";
import { vRow } from "./layout.js";
import { rowClassName } from "./py-columns.js";

const R = {
  select: pyRef("sqlalchemy", "select"),
  IntegrityError: pyRef("sqlalchemy.exc", "IntegrityError"),
};
const schemaRow = (name: string): string => pyRef(vRow(name), name);

/** The module-level refusal helper's name. */
const REFUSE = "_reference_not_admitted";

/** True when `agg`'s save probes at least one reference. */
export function hasAdmittedReferences(agg: AggregateIR, ctx: BoundedContextIR): boolean {
  return admittedFieldReferences(agg, ctx.aggregates).length > 0;
}

/** The module-level helper: the refusal a probe miss raises.  Empty when the
 *  aggregate admits no reference, so its repository is unchanged. */
export function pyRefAdmissionHelper(agg: AggregateIR, ctx: BoundedContextIR): string[] {
  if (!hasAdmittedReferences(agg, ctx)) return [];
  return [
    "class _ForeignKeyViolation(Exception):",
    '    """The driver-level error a reference outside the row\'s tenant reports:',
    '    the foreign-key violation SQLSTATE, so it is answered as a missing row."""',
    "",
    `    sqlstate = ${JSON.stringify(PG_FOREIGN_KEY_VIOLATION)}`,
    "",
    "",
    `def ${REFUSE}() -> ${R.IntegrityError}:`,
    `    return ${R.IntegrityError}("reference outside the row's tenant", None, _ForeignKeyViolation())`,
    "",
    "",
  ];
}

/** The probe lines at the head of `save` (8-space indent).  `aggVar` names the
 *  aggregate parameter.  Empty when the aggregate admits no reference. */
export function pyRefAdmissionLines(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  aggVar: string,
): string[] {
  const out: string[] = [];
  admittedFieldReferences(agg, ctx.aggregates).forEach((r, i) => {
    const values = localNamed(`${snake(r.target)}_ids`, i);
    const target = ctx.aggregates.find((a) => a.name === r.target)!;
    const row = schemaRow(rowClassName(tableOwnerName(target, ctx.aggregates)));
    out.push(
      `        ${values} = ${valuesExpr(r, agg, aggVar)}`,
      `        if ${values}:`,
      "            __known = (",
      "                await self._session.execute(",
      `                    ${R.select}(${row}.id).where(${row}.id.in_(list(${values})))`,
      "                )",
      "            ).scalars().all()",
      `            if len(set(__known)) != len(${values}):`,
      `                raise ${REFUSE}()`,
    );
  });
  return out;
}

/** The distinct reference values the row holds, as a `set` with absent ones
 *  dropped. */
function valuesExpr(r: FieldReference, agg: AggregateIR, aggVar: string): string {
  const clauses: string[] = [];
  let owner: Pick<AggregateIR, "contains"> = agg;
  let ownerVar = aggVar;
  for (const step of r.via) {
    const held = `${ownerVar}.${pythonIdent(step.contain)}`;
    const part = owner.contains.find((c) => c.name === step.contain)!.partName;
    ownerVar = instanceVar({ name: part });
    owner = agg.parts.find((p) => p.name === part)!;
    clauses.push(
      step.collection
        ? ` for ${ownerVar} in ${held}`
        : ` for ${ownerVar} in [${held}] if ${ownerVar} is not None`,
    );
  }
  const value = `${ownerVar}.${pythonIdent(r.field)}`;
  if (r.collection) return `{__value${clauses.join("")} for __value in (${value} or [])}`;
  return clauses.length === 0
    ? `{__value for __value in [${value}] if __value is not None}`
    : `{${value}${clauses.join("")} if ${value} is not None}`;
}
