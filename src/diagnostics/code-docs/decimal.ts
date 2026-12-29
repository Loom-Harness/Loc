// The `decimal` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `decimal` message family owns (`../messages/decimal.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.decimal-size": "04-type-system.md#exact-decimals--decimalp-s",
};
