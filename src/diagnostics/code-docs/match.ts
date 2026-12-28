// The `match` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `match` message family owns (`../messages/match.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.match-empty": "05-expressions.md#ternary--match",
  "loom.match-no-else": "05-expressions.md#ternary--match",
};
