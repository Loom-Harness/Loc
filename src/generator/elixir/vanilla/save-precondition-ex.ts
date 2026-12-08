// The Elixir spelling of an aggregate's guarded write (save-time preconditions,
// `src/ir/plan/save-preconditions.ts`; shared decisions in
// `src/generator/_persistence/save-precondition-sql.ts`).
//
// An Ecto write cannot carry a caller-supplied predicate and still tell "no such
// row" from "predicate failed", so the guard is a statement of its own, run from
// the changeset's `prepare_changes` hook: Ecto calls it inside the write's own
// transaction, immediately before the UPDATE / DELETE.  The guard is a no-op
// `UPDATE … SET id = id WHERE id = $1 AND <predicate>` that locks the row it
// matches until the transaction ends.  Zero rows on a row that exists means the
// stored row no longer satisfies the predicate, so the declared error is raised
// (`<App>.Kernel.SavePreconditionError`, answered by the fault handler) before anything
// is written; one row means the predicate held and the row stays locked, so the
// write that follows is atomic with the check.
//
// The writer's value of a field is read when the guard is attached to the
// changeset, which is BEFORE the persist-time `stamp onUpdate` `put_change`s
// run: the repository pipes the changeset through `guard_update/1` ahead of the
// stamps.  The `token` field's writer value is the loaded record's value, which
// the controller overlays with the client's `If-Match` echo.

import { savePreconditionTokenField } from "../../../ir/plan/index.js";
import type { SaveWrite } from "../../../ir/plan/save-preconditions.js";
import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { elixirString, snake } from "../../../util/naming.js";
import {
  type SavePreconditionHost,
  type SavePreconditionLeaves,
  type SavePreconditionProblem,
  saveFailureSteps,
  savePreconditionErrors,
  savePreconditionProblems,
  savePreconditionSql,
  savePreconditionWriterFields,
  spellBinds,
  storedColumnName,
} from "../../_persistence/save-precondition-sql.js";
import { qIdent } from "../../sql-pg.js";
import { kernelModule } from "../layout.js";

/** The query binding of the guarded table. */
const ROW = "r";

/** The local holding the token field's writer value. */
const EXPECTED_LOCAL = "expected";

/** True when `write` of `agg` is guarded by a save-time precondition. */
export function guardsWrite(agg: AggregateIR, write: SaveWrite): boolean {
  return savePreconditionErrors(agg, write).length > 0;
}

/** The struct field a write path's client-echoed version rides in when a
 *  precondition compares a `token` field: the controller overlays it with the
 *  `If-Match` tag.  Undefined when no precondition reads a token. */
export function preconditionTokenColumn(agg: AggregateIR): string | undefined {
  const token = savePreconditionTokenField(agg);
  return token ? snake(token.name) : undefined;
}

/** The loaded `record` with its token field replaced by the client's `If-Match`
 *  (the loaded value when the header is absent). */
export function recordAtExpectedToken(column: string): string {
  return `%{record | ${column}: expected_version || record.${column}}`;
}

const leaves: SavePreconditionLeaves = {
  prop: (name) => snake(name),
  stringBind: (value) => `type(^${elixirString(value)}, :string)`,
  writerBind: (field) => `type(^w_${snake(field.name)}, ${ROW}.${snake(field.name)})`,
};

function hostFor(agg: AggregateIR): SavePreconditionHost {
  const token = savePreconditionTokenField(agg);
  return {
    stored: (field) => qIdent(storedColumnName(field)),
    writer: "w",
    token: `type(^${EXPECTED_LOCAL}, ${ROW}.${snake(token?.name ?? "id")})`,
  };
}

/** The `from(r in <Agg>, where: …, update: [set: [id: r.id]])` query holding the
 *  stored row, filtered by `predicate` when one is given. */
function holdQuery(aggModule: string, predicate: string | undefined): string {
  const where = predicate ? `${ROW}.id == ^id and ${predicate}` : `${ROW}.id == ^id`;
  return `from(${ROW} in ${aggModule}, where: ${where}, update: [set: [id: ${ROW}.id]])`;
}

/** The Ecto `fragment(...)` of one rendered predicate. */
function fragmentOf(sql: ReturnType<typeof savePreconditionSql>): string {
  if (!sql) return "";
  const text = elixirString(spellBinds(sql, () => "?"));
  return sql.binds.length === 0
    ? `fragment(${text})`
    : `fragment(${text}, ${sql.binds.join(", ")})`;
}

/** The lines reading the writer values of `write` into `w_<field>` / `expected`
 *  locals: from the changeset's data plus changes for an update, from the
 *  record for a delete. */
function writerLocals(agg: AggregateIR, write: SaveWrite): string[] {
  const token = savePreconditionTokenField(agg)?.name;
  return savePreconditionWriterFields(agg, write).map((name) => {
    const column = snake(name);
    if (name === token) {
      return write === "update"
        ? `${EXPECTED_LOCAL} = Map.fetch!(changeset.data, :${column})`
        : `${EXPECTED_LOCAL} = record.${column}`;
    }
    return write === "update"
      ? `w_${column} = Ecto.Changeset.get_field(changeset, :${column})`
      : `w_${column} = record.${column}`;
  });
}

/** `lines` at `pad`, blank lines left bare. */
function indent(lines: readonly string[], pad: string): string[] {
  return lines.map((l) => (l === "" ? l : `${pad}${l}`));
}

/** The lines of the guard run inside `prepare_changes`. */
function guardLines(
  agg: AggregateIR,
  aggModule: string,
  appModule: string,
  write: SaveWrite,
): string[] {
  const host = hostFor(agg);
  const guard = savePreconditionSql(agg, write, host, leaves)!;
  const raise = (error: string): string =>
    `raise ${kernelModule(appModule, "SavePreconditionError")}, error: ${elixirString(error)}`;
  const steps = saveFailureSteps(agg, write).flatMap((step, i) => {
    if (!step.probe) return [`${raise(step.error)}`];
    const probe = savePreconditionSql(agg, write, host, leaves, step.probe)!;
    return [
      `{probe_${i}, _} = ${holdQuery(aggModule, fragmentOf(probe))} |> Repo.update_all([])`,
      `if probe_${i} == 0, do: ${raise(step.error)}`,
    ];
  });
  return [
    `id = cs.data.id`,
    `{held, _} = ${holdQuery(aggModule, fragmentOf(guard))} |> Repo.update_all([])`,
    ``,
    `if held == 0 do`,
    `  {stored, _} = ${holdQuery(aggModule, undefined)} |> Repo.update_all([])`,
    `  if stored > 0 do`,
    ...steps.map((l) => `    ${l}`),
    `  end`,
    `end`,
    ``,
    `cs`,
  ];
}

/** The repository's `guard_update/1` and `guard_delete/1`: each takes the
 *  changeset (or the record to delete) and returns the changeset with the
 *  guard attached to run inside its write's transaction.  Empty when no write
 *  of the aggregate is guarded. */
export function renderSaveGuards(agg: AggregateIR, aggModule: string, appModule: string): string {
  const blocks: string[] = [];
  if (guardsWrite(agg, "update")) {
    blocks.push(
      [
        `  # Save-time preconditions of the UPDATE: the writer's values are read here,`,
        `  # ahead of any persist-time stamp, and the guard runs in the write's transaction.`,
        `  @spec guard_update(Ecto.Changeset.t()) :: Ecto.Changeset.t()`,
        `  def guard_update(%Ecto.Changeset{} = changeset) do`,
        ...writerLocals(agg, "update").map((l) => `    ${l}`),
        ...(writerLocals(agg, "update").length > 0 ? [``] : []),
        `    Ecto.Changeset.prepare_changes(changeset, fn cs ->`,
        ...indent(guardLines(agg, aggModule, appModule, "update"), "      "),
        `    end)`,
        `  end`,
      ].join("\n"),
    );
  }
  if (guardsWrite(agg, "delete")) {
    blocks.push(
      [
        `  # Save-time preconditions of the DELETE.`,
        `  @spec guard_delete(${aggModule}.t()) :: Ecto.Changeset.t()`,
        `  def guard_delete(%${aggModule}{} = record) do`,
        ...writerLocals(agg, "delete").map((l) => `    ${l}`),
        ...(writerLocals(agg, "delete").length > 0 ? [``] : []),
        `    record`,
        `    |> Ecto.Changeset.change()`,
        `    |> Ecto.Changeset.prepare_changes(fn cs ->`,
        ...indent(guardLines(agg, aggModule, appModule, "delete"), "      "),
        `    end)`,
        `  end`,
      ].join("\n"),
    );
  }
  return blocks.length === 0 ? "" : `\n\n${blocks.join("\n\n")}\n`;
}

/** The `lib/<app>/kernel/save_precondition_error.ex` source — the exception a guarded
 *  write raises when the stored row no longer satisfies a precondition.  The
 *  fault handler answers it with the declared error's problem document. */
export function renderSavePreconditionErrorModule(
  appModule: string,
  problems: readonly SavePreconditionProblem[],
): string {
  const clauses = problems.map(
    (p) =>
      `  def problem(${elixirString(p.error)}),\n    do: {${p.status}, ${elixirString(p.type)}, ${elixirString(p.title)}, ${elixirString(p.detail)}, ${elixirString(p.code)}}`,
  );
  return `# Auto-generated.
defmodule ${kernelModule(appModule, "SavePreconditionError")} do
  @moduledoc """
  A guarded write matched no row: the stored row no longer satisfies a
  save-time \`precondition\`.  \`error\` names the declared error whose problem
  document the fault handler answers, at the status the api's \`httpStatus\`
  map resolved.
  """
  defexception [:error]

  @impl true
  def message(%__MODULE__{error: error}), do: "save-time precondition failed: " <> error

  @doc "The \`{status, type, title, detail, code}\` of a declared error's problem document."
${clauses.join("\n\n")}
end
`;
}

/** The problem documents of the save-time preconditions of `contexts`. */
export function savePreconditionProblemsOf(
  contexts: readonly Parameters<typeof savePreconditionProblems>[0][number][],
): SavePreconditionProblem[] {
  return savePreconditionProblems(contexts);
}
