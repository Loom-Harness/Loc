// The `sharing` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `sharing` message family owns (`../messages/sharing.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.shareable-no-tenancy": "17-auth.md#sharing--shareable",
  "loom.shareable-no-share": "17-auth.md#sharing--shareable",
  "loom.shareable-not-tenant-owned": "17-auth.md#sharing--shareable",
  "loom.share-partners-not-partnership": "17-auth.md#sharing--shareable",
  "loom.partnership-no-tenancy": "../tenancy.md#partnership-between-tenants",
  "loom.partnership-not-bound": "../tenancy.md#partnership-between-tenants",
  "loom.partnership-not-tenant-owned": "../tenancy.md#partnership-between-tenants",
  "loom.access-record-builtin":
    "02-systems-and-topology.md#the-access-reason-and-the-access-record",
  "loom.share-host-bypass": "17-auth.md#sharing--shareable",
  "loom.share-create-ungated": "17-auth.md#sharing--shareable",
};
