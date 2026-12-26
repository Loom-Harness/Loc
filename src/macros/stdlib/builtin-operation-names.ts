// The multi-word operation names the built-in macros write.  An operation of
// one of these names keeps `<Op><Agg>` as its handler name, whoever wrote it,
// so unfolding the macro changes no public name.
// `test/macro/builtin-operation-names-census.test.ts` holds the list to the
// macros.

export const BUILTIN_MULTI_WORD_OPERATIONS: ReadonlySet<string> = new Set([
  "changeRole",
  "softDelete",
]);
