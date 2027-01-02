// The `state` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `state` message family owns (`../messages/state.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.state-field-no-start": "13-workflows.md#a-state-field-must-have-a-first-value",
  "loom.state-persist-invalid": "15-ui-pages-structure.md#state-in-the-address",
  "loom.state-url-field-invalid": "15-ui-pages-structure.md#state-in-the-address",
  "loom.state-url-init-not-constant": "15-ui-pages-structure.md#state-in-the-address",
  "loom.state-url-name-taken": "15-ui-pages-structure.md#state-in-the-address",
  "loom.state-url-password": "15-ui-pages-structure.md#state-in-the-address",
};
