// The Elixir face of the `checksVersion` fact (`src/ir/enrich/version-check.ts`).
//
// A `versioned` row's save is guarded by Ecto's `optimistic_lock(:version)`: the
// UPDATE is conditioned on the version the changeset's DATA carries and bumps it
// by one, so a lost race matches no row, raises `Ecto.StaleEntryError`, and the
// repository rescues it to `{:error, :conflict}` (-> 409).  What differs per
// write path is WHICH version the data carries:
//
//   `handle`   — the version the handle was loaded at (a workflow / handler
//                body, or a route that names no version);
//   `if-match` — the client's `If-Match` tag, laid over the loaded struct by the
//                controller before the context function runs, so the guard
//                filters on the version the client was looking at.  An absent or
//                unparseable header leaves the loaded version in place.
//
// Only an operation route reads the header; nothing downstream of the
// controller sees the request.

import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { ROW_VERSION_COLUMN } from "../../../util/row-version.js";
import { preconditionTokenColumn, recordAtExpectedToken } from "./save-precondition-ex.js";
import { kernelModule } from "../layout.js";

/** True when the aggregate's row save runs the `optimistic_lock(:version)`
 *  guard — the decision every write-path emitter renders. */
export function savesLockVersion(agg: AggregateIR): boolean {
  return rowVersionGuarded(agg);
}

/** The controller binding of the client's expected version. */
export const EXPECTED_VERSION_BIND = "    expected_version = __expected_version(conn)\n";

/** The loaded `record` with its `row_version` counter replaced by the client's `If-Match`
 *  (the loaded version when the header is absent). */
const RECORD_AT_EXPECTED_VERSION = `%{record | ${ROW_VERSION_COLUMN}: expected_version || record.${ROW_VERSION_COLUMN}}`;

/** The loaded `record` laid over with the client's `If-Match` echo, on the field
 *  the aggregate's guarded write compares: the `token` a save-time precondition
 *  reads, else the built-in row-version counter. */
export function recordAtExpected(agg: AggregateIR): string {
  const column = preconditionTokenColumn(agg);
  return column ? recordAtExpectedToken(column) : RECORD_AT_EXPECTED_VERSION;
}

/** The controller's private `If-Match` parser, emitted once per controller that
 *  has at least one `if-match` route.  `appModule` names the app whose
 *  `MalformedIfMatchError` a refused header raises. */
export function expectedVersionHelper(appModule: string): string {
  return `

  # Parse the optimistic-concurrency precondition (the client's expected
  # \`rowVersion\`) from the \`if-match\` request header: \`*\` (any current
  # representation) and an absent header leave the loaded version in place; a
  # strong tag \`"3"\`, a weak tag \`W/"3"\` and a bare \`3\` name a version; anything
  # else is a client error, answered 400 \`problem.malformed-if-match\`.
  defp __expected_version(conn) do
    case get_req_header(conn, "if-match") do
      [value | _] ->
        raw = String.trim(value)

        case raw == "*" or Regex.run(~r/^(?:W\\/)?(?:"(\\d+)"|(\\d+))$/, raw) do
          true -> nil
          [_, "", bare] -> String.to_integer(bare)
          [_, quoted] -> String.to_integer(quoted)
          _ -> raise ${kernelModule(appModule, "MalformedIfMatchError")}, value
        end

      _ ->
        nil
    end
  end
`;
}

/** The request-map key a route lays the client's `If-Match` version under for
 *  an explicit handler's body to compare with the row it loads. */
export const EXPECTED_VERSION_PARAM = "__expected_version";
