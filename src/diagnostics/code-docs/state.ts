// The `state` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `state` message family owns (`../messages/state.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.state-field-no-start": "13-workflows.md#a-state-field-must-have-a-first-value",
};
