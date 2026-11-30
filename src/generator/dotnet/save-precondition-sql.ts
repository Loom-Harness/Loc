// The save-time preconditions of an aggregate's UPDATE / DELETE, rendered as a
// SQL predicate for the two .NET persistence adapters (EF Core, Dapper).
//
// The decision — which preconditions guard which write, and which `token`
// field the write compares — is the plan fact
// (`src/ir/plan/save-preconditions.ts`).  This module only spells it: it
// renders the predicate through the shared Postgres scalar renderer
// (`renderSqlScalarExpr`), binding the two kinds of leaf itself:
//
//   - `persisted.<field>` is the stored column of the row being written;
//   - a bare field / `this.<field>` is the WRITER's value, bound as a
//     statement parameter.  It is read off the aggregate being saved BEFORE
//     any persist-time `stamp` runs (the EF interceptor stamps inside
//     `SaveChanges`, after the guard; the Dapper stamp is computed into a
//     separate local), so it is the value the writer set.  The `token` field
//     is the client's `If-Match` echo, falling back to the loaded value.
//
// The shared decisions are `src/generator/_persistence/save-precondition-sql.ts`;
// this module is the C# leaf of them.  One predicate, two spellings: an EF raw-SQL `{n}` placeholder and a Dapper
// `@__pre<n>` parameter.

import { savePreconditionTokenField } from "../../ir/plan/index.js";
import type { SaveWrite } from "../../ir/plan/save-preconditions.js";
import type { AggregateIR, FieldIR, SavePreconditionIR } from "../../ir/types/loom-ir.js";
import {
  type SavePreconditionHost,
  type SavePreconditionLeaves,
  type SavePreconditionSql,
  saveFailureSteps,
  savePreconditionSql as sharedSql,
} from "../_persistence/save-precondition-sql.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";

export {
  type SavePreconditionHost,
  type SavePreconditionSql,
  savePreconditionErrors,
  spellBinds,
  storedColumnName,
} from "../_persistence/save-precondition-sql.js";

const N = DOMAIN_NAMES.csharp;

/** The C# value a field's writer value binds as: an enum is stored as its name
 *  and an id as its raw value; every other root scalar binds as itself. */
const LEAVES: SavePreconditionLeaves = {
  prop: (name) => N.prop(name),
  stringBind: (value) => JSON.stringify(value),
  writerBind(f: FieldIR, access: string): string {
    const optional = f.type.kind === "optional" || f.optional === true;
    const t = f.type.kind === "optional" ? f.type.inner : f.type;
    const dot = optional ? "?." : ".";
    if (t.kind === "enum") return `${access}${dot}ToString()`;
    if (t.kind === "id") return `${access}${dot}Value`;
    return access;
  },
};

/** The predicate guarding `write` on `agg`: every precondition AND-ed, or null
 *  when the write is unguarded.  `only` renders one precondition alone. */
export function savePreconditionSql(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
  write: SaveWrite,
  host: SavePreconditionHost,
  only?: SavePreconditionIR,
): SavePreconditionSql | null {
  return sharedSql(agg, write, host, LEAVES, only);
}

/** `int? expectedVersion` carrier of the token field's writer value:
 *  `expectedVersion ?? <writer>.<Token>`, or null when no precondition reads a
 *  token. */
export function tokenExpectedExpr(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
  writer: string,
): string | null {
  const token = savePreconditionTokenField(agg);
  return token ? `expectedVersion ?? ${writer}.${N.prop(token.name)}` : null;
}

/** The lines raised when a guarded write matched no row, one probe per
 *  `saveFailureSteps` step.  `holds` spells a C# boolean expression probing
 *  one precondition's predicate. */
export function failureLines(
  agg: Pick<AggregateIR, "name" | "fields" | "savePreconditions">,
  write: SaveWrite,
  idExpr: string,
  indent: string,
  host: SavePreconditionHost,
  holds: (guard: SavePreconditionSql) => string,
): string[] {
  const raise = (error: string): string =>
    `throw new SavePreconditionException(${JSON.stringify(error)}, ${JSON.stringify(agg.name)}, ${idExpr});`;
  return saveFailureSteps(agg, write).map((step) => {
    if (!step.probe) return `${indent}${raise(step.error)}`;
    const guard = savePreconditionSql(agg, write, host, step.probe);
    return `${indent}if (!(${holds(guard!)})) ${raise(step.error)}`;
  });
}
