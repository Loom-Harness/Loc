// The `stamp` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `stamp` message family owns (`../messages/stamp.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.stamp-target-not-stamped":
    "03-domain-modeling.md#protected-and-stamped--who-changes-a-field",
  "loom.stamped-without-stamp": "03-domain-modeling.md#protected-and-stamped--who-changes-a-field",
  "loom.stamped-field-default": "03-domain-modeling.md#protected-and-stamped--who-changes-a-field",
  "loom.stamped-field-place": "03-domain-modeling.md#protected-and-stamped--who-changes-a-field",
  "loom.protected-field-place": "03-domain-modeling.md#protected-and-stamped--who-changes-a-field",
  "loom.stamp-compound-assign":
    "11-capabilities-filters-stamps.md#stamp-oncreateonupdate-----lifecycle-assignments",
  "loom.stamp-reads-stamped":
    "11-capabilities-filters-stamps.md#stamp-oncreateonupdate-----lifecycle-assignments",
  "loom.stamp-field-missing":
    "11-capabilities-filters-stamps.md#stamp-oncreateonupdate-----lifecycle-assignments",
  "loom.stamp-reads-aggregate-unsupported":
    "11-capabilities-filters-stamps.md#validator-gated-stamp-cases",
};
