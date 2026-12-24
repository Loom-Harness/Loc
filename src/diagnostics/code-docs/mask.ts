// The `mask` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `mask` message family owns (`../messages/mask.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.mask-flow": "07-invariants-derived-functions.md#mask-unless--field-read-redaction",
  "loom.mask-exposed": "07-invariants-derived-functions.md#mask-unless--field-read-redaction",
  "loom.mask-exposed-nothing":
    "07-invariants-derived-functions.md#mask-unless--field-read-redaction",
  "loom.mask-row-field": "03-domain-modeling.md#what-internal-and-secret-promise",
  "loom.mask-value-object-field":
    "07-invariants-derived-functions.md#mask-unless--field-read-redaction",
  "loom.mask-unless-not-bool":
    "07-invariants-derived-functions.md#mask-unless--field-read-redaction",
};
