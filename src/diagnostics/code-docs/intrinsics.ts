// The `intrinsics` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `intrinsics` message family owns (`../messages/intrinsics.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.intrinsic-format-pattern": "05-expressions.md#scalar-intrinsics",
  "loom.intrinsic-parse": "05-expressions.md#parsing-text",
};
