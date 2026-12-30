// The `nullable` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `nullable` message family owns (`../messages/nullable.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.nullable-receiver": "04-type-system.md#options--t",
};
