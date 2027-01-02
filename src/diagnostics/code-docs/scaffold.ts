// The `scaffold` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `scaffold` message family owns (`../messages/scaffold.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.scaffold-list-of": "22-macros.md#search-and-filters-on-a-list",
  "loom.scaffold-list-field": "22-macros.md#search-and-filters-on-a-list",
  "loom.scaffold-handlers-of": "22-macros.md#handler-and-route-macros",
  "loom.scaffold-name-taken": "22-macros.md#handler-and-route-macros",
};
