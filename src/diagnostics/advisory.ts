// ---------------------------------------------------------------------------
// The ADVISORY diagnostic codes — the `Suggestions:` channel.
//
// A handful of phase-⑦ checks emit ADVICE rather than a verdict: the model is
// legal, the compiler has spotted a shape that is usually a mistake, and the
// author decides.  These ride the normal `validateLoomModel` output at
// WARNING severity (so every surface already carries them — LSP squiggles,
// the playground's Problems rows, `parse --json`, `generate --json`) but are
// deliberately kept OUT of the `N warning(s).` count and printed under their
// own `Suggestions (N):` heading by `ddd parse` / `ddd generate system`.
//
// This set is the one place that decides which codes get that treatment.  It
// was a pair of `d.code !== "loom.index-suggestion"` literals in
// the CLI — which meant the second advisory to arrive would silently
// come out labelled `warning` and inflate the count, the exact
// parse-disagrees-with-generate failure the shared IR printer exists to
// prevent.
//
// Pure, import-free leaf like its siblings `messages.ts` and `code-docs.ts`:
// consumed by the browser playground, so it must stay Node-free.
// ---------------------------------------------------------------------------

/** Codes whose diagnostics are advice, never a verdict.  Each is
 *  warning-severity, never affects an exit code, and prints under
 *  `Suggestions:` rather than among the warnings. */
export const ADVISORY_CODES: ReadonlySet<string> = new Set([
  // A query-filtered column with no covering leading-column index
  // (`src/ir/validate/checks/index-suggestion-checks.ts`).
  "loom.index-suggestion",
  // A `softDeletable` aggregate whose `crud` destroy is a hard DELETE —
  // documented, but rarely what the author meant
  // (`src/ir/validate/checks/crud-hard-delete-checks.ts`).
  "loom.crud-hard-delete",
  // An aggregate no code path can construct — legal, sometimes deliberate
  // (a read-only table fed out of band, or a fixture that only pins emission)
  // and worth saying out loud either way
  // (`src/ir/validate/checks/aggregate-constructible-checks.ts`).
  "loom.aggregate-not-constructible",
  // A loop over a list read calls a `when`-gated operation whose gate the
  // read's predicate does not syntactically carry — the data may still
  // satisfy it (`src/ir/validate/checks/loop-gate-implication-checks.ts`).
  "loom.loop-gate-not-implied",
  // An operation with a `can` query calls another whose gate is judged at the
  // call, which the query does not answer
  // (`src/ir/validate/checks/called-operation-checks.ts`).
  "loom.called-operation-gate-not-in-can",
  // A listener or a service-principal block runs an operation that may call one whose gate
  // never admits it (`src/ir/validate/checks/reactor-principal-checks.ts`).
  "loom.called-operation-gate-refuses",
  // A call that causes an outside effect inside a database transaction
  // (`src/ir/validate/checks/transaction-hint-checks.ts`).
  "loom.effect-in-transaction",
  // A stored optional value object with no required field: absent and
  // present-with-every-field-unset are the same all-NULL row
  // (`src/ir/validate/checks/valueobject-no-required-field-checks.ts`).
  "loom.valueobject-no-required-field",
]);

/** True when a diagnostic code belongs to the advisory `Suggestions:`
 *  channel rather than the warning count. */
export function isAdvisoryCode(code: string | undefined): boolean {
  return code !== undefined && ADVISORY_CODES.has(code);
}
