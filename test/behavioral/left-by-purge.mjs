/** The tables of `closed-org.ddd` that still name a tenant once it is purged, sorted.  Read
 *  by the nightly job checks (`ops-jobs.mjs`) and by `test/system/purge-leftovers.test.ts`.
 *
 *  A new one is a row the purge must delete, unless `docs/tenancy.md` → "Purging a closed
 *  tenant" says it stays. */
export const LEFT_BY_PURGE = [
  // History.
  "people.access_records",
  "people.audit_entries",
  // Shared data: a fold of a shared event, a field called `tenantId`, and the address of an
  // uploaded file.
  "people.closed_orgses",
  "people.listings",
  "people.notices",
  // The registry row, and the partner's own row.
  "people.orgs",
  "people.partners",
];
