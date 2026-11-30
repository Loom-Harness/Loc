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
// One predicate, two spellings: an EF raw-SQL `{n}` placeholder and a Dapper
// `@__pre<n>` parameter.

import { savePreconditionsOf, savePreconditionTokenField } from "../../ir/plan/index.js";
import type { SaveWrite } from "../../ir/plan/save-preconditions.js";
import type { AggregateIR, ExprIR, FieldIR, SavePreconditionIR } from "../../ir/types/loom-ir.js";
import { snake } from "../../util/naming.js";
import { SAVE_PRECONDITION_DEFAULT_ERROR } from "../../util/save-precondition.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { renderSqlScalarExpr } from "../sql-pg-expr.js";

const N = DOMAIN_NAMES.csharp;

/** Marks one bound value in the rendered SQL until a spelling replaces it. */
const BIND = "\u0000";

/** A predicate rendered to SQL text with `BIND`-delimited bound values. */
export interface SavePreconditionSql {
  sql: string;
  /** The C# expression of each bound value, in order of appearance. */
  binds: string[];
}

/** How an adapter spells the pieces of a guarded write. */
export interface SavePreconditionHost {
  /** The SQL spelling of a stored column read of `field` (`persisted.<field>`). */
  stored(field: FieldIR): string;
  /** The C# expression naming the writer's aggregate. */
  writer: string;
  /** The C# local holding the token field's writer value. */
  token: string;
}

/** The C# value a field's writer value binds as: an enum is stored as its name
 *  and an id as its raw value; every other root scalar binds as itself. */
function writerBind(f: FieldIR, access: string): string {
  const optional = f.type.kind === "optional" || f.optional === true;
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  const dot = optional ? "?." : ".";
  if (t.kind === "enum") return `${access}${dot}ToString()`;
  if (t.kind === "id") return `${access}${dot}Value`;
  return access;
}

function refusal(name: string): never {
  throw new Error(`save-time precondition reads '${name}', which is not a field of the aggregate`);
}

/** Render one precondition's predicate against `host`. */
function renderPredicate(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
  predicate: ExprIR,
  host: SavePreconditionHost,
  binds: string[],
): string {
  const tokenName = savePreconditionTokenField(agg)?.name;
  const bind = (expr: string): string => {
    binds.push(expr);
    return `${BIND}${binds.length - 1}${BIND}`;
  };
  const writerOf = (name: string): string => {
    const field = agg.fields.find((f) => f.name === name);
    if (!field) return refusal(name);
    const access = name === tokenName ? host.token : `${host.writer}.${N.prop(name)}`;
    return bind(name === tokenName ? access : writerBind(field, access));
  };
  const storedOf = (name: string): string => {
    const field = agg.fields.find((f) => f.name === name);
    return field ? host.stored(field) : refusal(name);
  };
  return renderSqlScalarExpr(predicate, {
    columnFor: (name) => snake(name),
    read(e) {
      if (e.kind === "literal" && e.lit === "string") return bind(JSON.stringify(e.value));
      if (e.kind === "member" && e.receiver.kind === "ref" && e.receiver.refKind === "persisted") {
        return storedOf(e.member);
      }
      if (e.kind === "member" && e.receiver.kind === "this") return writerOf(e.member);
      if (e.kind === "ref" && e.refKind === "this-prop") return writerOf(e.name);
      return undefined;
    },
  });
}

/** The predicate guarding `write` on `agg`: every precondition AND-ed, or null
 *  when the write is unguarded.  `only` renders one precondition alone. */
export function savePreconditionSql(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
  write: SaveWrite,
  host: SavePreconditionHost,
  only?: SavePreconditionIR,
): SavePreconditionSql | null {
  const preconditions = only ? [only] : savePreconditionsOf(agg, write);
  if (preconditions.length === 0) return null;
  const binds: string[] = [];
  const parts = preconditions.map((p) => renderPredicate(agg, p.predicate, host, binds));
  return { sql: parts.length === 1 ? parts[0]! : `(${parts.join(" AND ")})`, binds };
}

/** The predicate text with each bound value spelled by `spell(index)`. */
export function spellBinds(g: SavePreconditionSql, spell: (index: number) => string): string {
  return g.sql
    .split(BIND)
    .map((piece, i) => (i % 2 === 1 ? spell(Number(piece)) : piece))
    .join("");
}

/** The distinct errors the preconditions of `write` answer, in declaration order. */
export function savePreconditionErrors(
  agg: Pick<AggregateIR, "savePreconditions">,
  write: SaveWrite,
): string[] {
  return [...new Set(savePreconditionsOf(agg, write).map((p) => p.error))];
}

/** The `snake_case` column of a root scalar field. */
export function storedColumnName(field: FieldIR): string {
  return snake(field.name);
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

/** The lines raised when a guarded write matched no row.  One declared error
 *  throws directly; several probe each precondition against the stored row, in
 *  declaration order, and raise the first that no longer holds (the last when
 *  each holds alone — a concurrent change raced the write).  `holds` spells a
 *  C# boolean expression probing one precondition's predicate. */
export function failureLines(
  agg: Pick<AggregateIR, "name" | "fields" | "savePreconditions">,
  write: SaveWrite,
  idExpr: string,
  indent: string,
  host: SavePreconditionHost,
  holds: (guard: SavePreconditionSql) => string,
): string[] {
  const preconditions = savePreconditionsOf(agg, write);
  const raise = (error: string): string =>
    `throw new SavePreconditionException(${JSON.stringify(error)}, ${JSON.stringify(agg.name)}, ${idExpr});`;
  const errors = [...new Set(preconditions.map((p) => p.error))];
  if (errors.length <= 1)
    return [`${indent}${raise(errors[0] ?? SAVE_PRECONDITION_DEFAULT_ERROR)}`];
  const out: string[] = [];
  for (const p of preconditions.slice(0, -1)) {
    const guard = savePreconditionSql(agg, write, host, p);
    if (!guard) continue;
    out.push(`${indent}if (!(${holds(guard)})) ${raise(p.error)}`);
  }
  out.push(`${indent}${raise(preconditions.at(-1)!.error)}`);
  return out;
}
