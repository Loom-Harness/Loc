// The repository-side lines of a guarded write, shared by both node
// persistence adapters.  An adapter supplies the spelling of the predicate and
// of an existence probe; the shape — the writer's token, the zero-rows
// failure, which error — is one answer here.

import { savePreconditionsOf, savePreconditionTokenField } from "../../ir/plan/index.js";
import type { SaveWrite } from "../../ir/plan/save-preconditions.js";
import type { AggregateIR } from "../../ir/types/loom-ir.js";
import { SAVE_PRECONDITION_DEFAULT_ERROR } from "../../util/save-precondition.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import type { SavePreconditionHost, SavePreconditionSql } from "./save-precondition-sql.js";
import { savePreconditionSql, savePreconditionWriterFields } from "./save-precondition-sql.js";
import { T } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** The parameter a guarded `save` / `delete` takes for the client's `If-Match`
 *  echo of the token field — the name every adapter's route call threads. */
export const EXPECTED_PARAM = "expectedVersion";

/** The local holding the token field's writer value. */
const EXPECTED_LOCAL = "expected";

/** The `, expectedVersion?: number` parameter suffix of a guarded write, empty
 *  when no precondition reads a token. */
export function expectedParam(agg: Pick<AggregateIR, "fields" | "savePreconditions">): string {
  return savePreconditionTokenField(agg) ? `, ${EXPECTED_PARAM}?: number` : "";
}

/** `const expected = expectedVersion ?? <writer>.<token>;`, or none. */
export function expectedLocalLine(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
  writer: string,
  indent: string,
): string[] {
  const token = savePreconditionTokenField(agg);
  if (!token) return [];
  return [
    `${indent}const ${EXPECTED_LOCAL} = ${EXPECTED_PARAM} ?? ${writer}.${N.prop(token.name)};`,
  ];
}

/** The rendered guard of `write`, or null when it is unguarded. */
export function writeGuard(
  agg: AggregateIR,
  write: SaveWrite,
  host: Omit<SavePreconditionHost, "token">,
): SavePreconditionSql | null {
  return savePreconditionSql(agg, write, { ...host, token: EXPECTED_LOCAL });
}

/** True when a `delete` of `agg` needs the stored writer instance: some
 *  precondition reads a writer field (the token included, for its fallback). */
export function deleteReadsWriter(agg: AggregateIR): boolean {
  return savePreconditionWriterFields(agg, "delete").length > 0;
}

/** The lines raised when a guarded write matched no row.  One declared error
 *  throws directly; several probe each precondition against the stored row, in
 *  declaration order, and raise the first that no longer holds (the last when
 *  each holds alone — a concurrent change raced the write).  `holds` spells
 *  `await`-ing an existence probe of one precondition's SQL. */
export function failureLines(
  agg: AggregateIR,
  write: SaveWrite,
  idExpr: string,
  indent: string,
  host: Omit<SavePreconditionHost, "token">,
  holds: (guard: SavePreconditionSql) => string,
): string[] {
  const preconditions = savePreconditionsOf(agg, write);
  const raise = (error: string) =>
    `throw new ${T.SavePreconditionError}(${JSON.stringify(error)}, ${JSON.stringify(agg.name)}, ${idExpr});`;
  const errors = [...new Set(preconditions.map((p) => p.error))];
  if (errors.length <= 1)
    return [`${indent}${raise(errors[0] ?? SAVE_PRECONDITION_DEFAULT_ERROR)}`];
  const out: string[] = [];
  for (const p of preconditions.slice(0, -1)) {
    const guard = savePreconditionSql(agg, write, { ...host, token: EXPECTED_LOCAL }, p);
    if (!guard) continue;
    out.push(`${indent}if (!(${holds(guard)})) ${raise(p.error)}`);
  }
  out.push(`${indent}${raise(preconditions.at(-1)!.error)}`);
  return out;
}
