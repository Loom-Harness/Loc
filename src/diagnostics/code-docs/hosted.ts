// The `hosted` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `hosted` message family owns (`../messages/hosted.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.hosted-context-without-records": "22-macros.md#scaffold-family--application--transport",
  "loom.hosted-type-name-collision": "03-domain-modeling.md#aggregate",
};
