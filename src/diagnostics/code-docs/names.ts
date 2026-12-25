// The `names` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `names` message family owns (`../messages/names.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.foreign-name-unqualified": "02-systems-and-topology.md#foreign-names",
  "loom.foreign-name-clash": "02-systems-and-topology.md#foreign-names",
  "loom.foreign-internal-declaration": "02-systems-and-topology.md#published-declarations",
  "loom.foreign-service-call": "23-domain-services-and-seeds.md#calling-one",
  "loom.value-unknown": "01-lexical-structure.md#soft-keywords",
  "loom.unchecked-position": "03-domain-modeling.md#unchecked--a-reference-stored-as-given",
  "loom.unchecked-same-context": "03-domain-modeling.md#unchecked--a-reference-stored-as-given",
  "loom.builtin-readonly": "../stdlib.md#built-in-aggregates",
  "loom.builtin-position": "../stdlib.md#built-in-aggregates",
  "loom.reserved-context-name": "01-lexical-structure.md#names-the-generated-code-binds",
  "loom.reserved-type-name": "01-lexical-structure.md#names-the-generated-code-binds",
  "loom.reserved-member-name": "01-lexical-structure.md#names-the-generated-code-binds",
  "loom.reserved-event-field": "01-lexical-structure.md#names-the-generated-code-binds",
  "loom.reserved-union-field": "01-lexical-structure.md#names-the-generated-code-binds",
  "loom.reserved-aggregate-verb": "10-repositories-and-queries.md#reads-go-through-the-aggregate",
  "loom.reserved-derived-on-vo": "07-invariants-derived-functions.md#reserved-display-and-inspect",
  "loom.reserved-not-emitted": "14-apis-storage-resources-channels.md#connection-sources",
};
