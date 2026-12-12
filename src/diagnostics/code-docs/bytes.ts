// The `bytes` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `bytes` message family owns (`../messages/bytes.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.bytes-max": "04-type-system.md#byte-strings--bytesmax-n",
  "loom.bytes-position": "04-type-system.md#byte-strings--bytesmax-n",
  "loom.bytes-record": "04-type-system.md#byte-strings--bytesmax-n",
};
