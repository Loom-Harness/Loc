// The `store` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `store` message family owns (`../messages/store.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.store-current-user-unbound":
    "15-ui-pages-structure.md#store--shared-client-state-with-a-lifetime",
  "loom.store-init-not-constant":
    "15-ui-pages-structure.md#store--shared-client-state-with-a-lifetime",
};
