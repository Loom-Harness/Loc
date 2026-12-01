// The target-neutral decisions behind a save-time precondition rendered as a
// SQL predicate on a guarded `UPDATE … WHERE` / `DELETE … WHERE`.
//
// Which preconditions guard which write, and which `token` field a write
// compares, are the plan fact (`src/ir/plan/save-preconditions.ts`).  This
// module owns the rest of what two targets choosing differently would be a bug:
//
//   - `persisted.<field>` reads the stored column of the row being written;
//   - a bare field / `this.<field>` is the WRITER's value, bound as a statement
//     parameter, in order of first appearance in the predicate; the `token`
//     field's writer value is the client's `If-Match` echo (falling back to the
//     loaded value), bound as the host's token local, never converted;
//   - a string literal is a bound parameter, not inlined text;
//   - which fields' writer values a write reads (`savePreconditionWriterFields`);
//   - the error a write answers: the declared one, or the stdlib
//     `ConcurrencyConflict` when none is named, and in what order several
//     distinct errors are told apart after a zero-row write
//     (`saveFailureSteps`).
//
// A target supplies only its leaf syntax through `SavePreconditionLeaves` and
// `SavePreconditionHost` (property spelling, the bound value of a field, the
// stored-column spelling, the placeholder and raise lines it builds from the
// rendered text).  `test/generator/_persistence/save-precondition-census.test.ts`
// forbids a target from re-deriving any of the above.

import { savePreconditionsOf, savePreconditionTokenField } from "../../ir/plan/index.js";
import type { SaveWrite } from "../../ir/plan/save-preconditions.js";
import { hasSavePreconditions } from "../../ir/plan/save-preconditions.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  FieldIR,
  SavePreconditionIR,
} from "../../ir/types/loom-ir.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { errorVariantCode, errorVariantResponse } from "../../ir/util/wire-policy.js";
import { snake } from "../../util/naming.js";
import { SAVE_PRECONDITION_DEFAULT_ERROR } from "../../util/save-precondition.js";
import { renderSqlScalarExpr } from "../sql-pg-expr.js";

/** Marks one bound value in the rendered SQL until a spelling replaces it. */
const BIND = "\u0000";

/** A predicate rendered to SQL text with `BIND`-delimited bound values. */
export interface SavePreconditionSql {
  sql: string;
  /** The target-language expression of each bound value, in order of appearance. */
  binds: string[];
}

/** How a host names the pieces of a guarded write. */
export interface SavePreconditionHost {
  /** The SQL spelling of a stored column read of `field` (`persisted.<field>`). */
  stored(field: FieldIR): string;
  /** The expression naming the writer's instance. */
  writer: string;
  /** The local holding the token field's writer value. */
  token: string;
}

/** The leaf syntax of one target language. */
export interface SavePreconditionLeaves {
  /** The writer instance's property spelling of a field name. */
  prop(name: string): string;
  /** The target expression binding `field`'s writer value read as `access`. */
  writerBind(field: FieldIR, access: string): string;
  /** The target expression binding a string literal. */
  stringBind(value: string): string;
}

/** The `snake_case` column name of a root scalar field. */
export function storedColumnName(field: FieldIR): string {
  return snake(field.name);
}

function refusal(name: string): never {
  throw new Error(`save-time precondition reads '${name}', which is not a field of the aggregate`);
}

/** Render one precondition's predicate against `host`. */
function renderPredicate(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
  predicate: ExprIR,
  host: SavePreconditionHost,
  leaves: SavePreconditionLeaves,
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
    if (name === tokenName) return bind(host.token);
    return bind(leaves.writerBind(field, `${host.writer}.${leaves.prop(name)}`));
  };
  const storedOf = (name: string): string => {
    const field = agg.fields.find((f) => f.name === name);
    return field ? host.stored(field) : refusal(name);
  };
  return renderSqlScalarExpr(predicate, {
    columnFor: (name) => snake(name),
    read(e) {
      if (e.kind === "literal" && e.lit === "string") return bind(leaves.stringBind(e.value));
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
  leaves: SavePreconditionLeaves,
  only?: SavePreconditionIR,
): SavePreconditionSql | null {
  const preconditions = only ? [only] : savePreconditionsOf(agg, write);
  if (preconditions.length === 0) return null;
  const binds: string[] = [];
  const parts = preconditions.map((p) => renderPredicate(agg, p.predicate, host, leaves, binds));
  return { sql: parts.length === 1 ? parts[0]! : `(${parts.join(" AND ")})`, binds };
}

/** The predicate text with each bound value spelled by `spellBind(index)`. */
export function spellBinds(g: SavePreconditionSql, spellBind: (index: number) => string): string {
  return spellBindsWithText(g, spellBind, (text) => text);
}

/** The predicate text with `spellBind(index)` for each bound value and
 *  `spellText(text)` for the SQL between them. */
export function spellBindsWithText(
  g: SavePreconditionSql,
  spellBind: (index: number) => string,
  spellText: (text: string) => string,
): string {
  return g.sql
    .split(BIND)
    .map((piece, i) => (i % 2 === 1 ? spellBind(Number(piece)) : spellText(piece)))
    .join("");
}

/** The distinct errors the preconditions of `write` answer, in declaration order. */
export function savePreconditionErrors(
  agg: Pick<AggregateIR, "savePreconditions">,
  write: SaveWrite,
): string[] {
  return [...new Set(savePreconditionsOf(agg, write).map((p) => p.error))];
}

/** The fields whose WRITER value the preconditions of `write` read (a bare
 *  field or `this.<field>`), in first-read order. */
export function savePreconditionWriterFields(
  agg: Pick<AggregateIR, "savePreconditions">,
  write: SaveWrite,
): string[] {
  const out: string[] = [];
  for (const p of savePreconditionsOf(agg, write)) {
    walkExprDeep(p.predicate, (e) => {
      const name =
        e.kind === "member" && e.receiver.kind === "this"
          ? e.member
          : e.kind === "ref" && e.refKind === "this-prop"
            ? e.name
            : undefined;
      if (name !== undefined && !out.includes(name)) out.push(name);
    });
  }
  return out;
}

/** One step of the answer to a guarded write that matched no row.  A step with
 *  a `probe` raises its `error` when that precondition no longer holds against
 *  the stored row; the last step has none and raises unconditionally. */
export interface SaveFailureStep {
  probe?: SavePreconditionIR;
  error: string;
}

/** The steps answering a zero-row guarded write.  One declared error (or none:
 *  the default) raises directly; several distinct errors probe each
 *  precondition in declaration order and raise the first that no longer holds,
 *  the last when each holds alone (a concurrent change raced the write). */
export function saveFailureSteps(
  agg: Pick<AggregateIR, "savePreconditions">,
  write: SaveWrite,
): SaveFailureStep[] {
  const preconditions = savePreconditionsOf(agg, write);
  const errors = [...new Set(preconditions.map((p) => p.error))];
  if (errors.length <= 1) return [{ error: errors[0] ?? SAVE_PRECONDITION_DEFAULT_ERROR }];
  return [
    ...preconditions.slice(0, -1).map((probe) => ({ probe, error: probe.error })),
    { error: preconditions.at(-1)!.error },
  ];
}

/** One declared error a save-time precondition answers, as its resolved
 *  problem document. */
export interface SavePreconditionProblem {
  error: string;
  status: number;
  type: string;
  title: string;
  detail: string;
  code: string;
}

/** The problem document of every save-time precondition error of `contexts`'
 *  aggregates, in first-declared order (an error name resolves through the
 *  first context declaring it).  Its status resolves through the api's
 *  `httpStatus` map at generation time. */
export function savePreconditionProblems(
  contexts: readonly {
    name: BoundedContextIR["name"];
    errorStatusOverrides?: BoundedContextIR["errorStatusOverrides"];
    aggregates: readonly AggregateIR[];
  }[],
): SavePreconditionProblem[] {
  const out = new Map<string, SavePreconditionProblem>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (!hasSavePreconditions(agg)) continue;
      for (const error of [
        ...savePreconditionErrors(agg, "update"),
        ...savePreconditionErrors(agg, "delete"),
      ]) {
        if (out.has(error)) continue;
        const r = errorVariantResponse(error, ctx.errorStatusOverrides);
        out.set(error, {
          error,
          status: r.status,
          type: r.type,
          title: r.title,
          detail: r.detail,
          code: errorVariantCode(ctx.name, error),
        });
      }
    }
  }
  return [...out.values()];
}
