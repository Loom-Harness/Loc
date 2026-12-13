// The `snapshot` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `snapshot` message family owns (`../messages/snapshot.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.snapshot-operand": "05-expressions.md#snapshot-and-changes",
  "loom.snapshot-no-response": "05-expressions.md#snapshot-and-changes",
};
