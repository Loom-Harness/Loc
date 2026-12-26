// The `tenancy` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `tenancy` message family owns (`../messages/tenancy.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.tenant-owned-partial-hierarchy":
    "08-inheritance-and-polymorphism.md#backend-gating--validation",
  "loom.tenancy-crossing": "../tenancy.md#several-tenancies",
  "loom.tenancy-deployable-several": "../tenancy.md#several-tenancies",
  "loom.tenancy-owned-unjoined": "../tenancy.md#several-tenancies",
  "loom.tenancy-shared-tenant-context": "../tenancy.md#several-tenancies",
  "loom.tenancy-join-missing": "../tenancy.md#several-tenancies",
  "loom.tenancy-binding-elsewhere": "../tenancy.md#several-tenancies",
  "loom.tenancy-claim-shared": "../tenancy.md#several-tenancies",
  "loom.tenancy-registry-duplicate": "../tenancy.md#several-tenancies",
  "loom.tenancy-block-duplicate": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-join-unknown": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-block-registry-elsewhere": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-entry-kind": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-entry-duplicate": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-entry-unknown-aggregate": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-source-unknown": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-source-needs-auth": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-source-no-tenancy": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-claim-disagreement": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-source-frontend": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-tenant-missing": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-nobody-enters": "../tenancy.md#the-tenancy-block",
  "loom.tenancy-registry-event-sourced-unsupported":
    "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-registry-remote-unsupported": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-test-tenant-context-placement": "17-auth.md#tenant-less-bodies",
  "loom.tenancy-test-tenant-no-tenancy": "17-auth.md#tenant-less-bodies",
  "loom.tenancy-test-tenant-key-unknown": "17-auth.md#tenant-less-bodies",
  "loom.tenancy-test-tenant-missing": "17-auth.md#tenant-less-bodies",
  "loom.tenancy-test-tenant-unknown": "17-auth.md#tenant-less-bodies",
  "loom.cross-tenant-rung-ungated": "17-auth.md#row-rules-when-and-own",
  "loom.cross-tenant-emit-unpartnered": "../tenancy.md#events-between-partner-tenants",
  "loom.cross-tenant-write": "17-auth.md#tenant-less-bodies",
  "loom.tenancy-root-create-ungated": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-ref-unresolvable": "02-systems-and-topology.md#reference-admission",
  "loom.shareable-no-tenancy": "17-auth.md#sharing--shareable",
  "loom.shareable-no-share": "17-auth.md#sharing--shareable",
  "loom.shareable-not-tenant-owned": "17-auth.md#sharing--shareable",
  "loom.share-partners-not-partnership": "17-auth.md#sharing--shareable",
  "loom.tenant-membership-no-tenancy": "17-auth.md#membership--tenantmembership",
  "loom.tenant-membership-not-bound": "17-auth.md#membership--tenantmembership",
  "loom.tenant-membership-not-tenant-owned": "17-auth.md#membership--tenantmembership",
  "loom.tenant-membership-invite-ttl": "17-auth.md#membership--tenantmembership",
  "loom.tenant-membership-no-manage": "17-auth.md#membership--tenantmembership",
  "loom.tenant-membership-erase-gate": "17-auth.md#membership--tenantmembership",
  "loom.tenant-membership-user-fields": "17-auth.md#membership--tenantmembership",
  "loom.partnership-no-tenancy": "../tenancy.md#partnership-between-tenants",
  "loom.partnership-not-bound": "../tenancy.md#partnership-between-tenants",
  "loom.partnership-not-tenant-owned": "../tenancy.md#partnership-between-tenants",
  "loom.tenant-registry-authored": "../tenancy.md#the-tenancy-block",
  "loom.access-record-builtin":
    "02-systems-and-topology.md#the-access-reason-and-the-access-record",
  "loom.share-host-bypass": "17-auth.md#sharing--shareable",
  "loom.share-create-ungated": "17-auth.md#sharing--shareable",
  "loom.tenantless-tenant-work": "17-auth.md#tenant-less-bodies",
  "loom.with-provider": "17-auth.md#the-with-statement",
  "loom.with-placement": "17-auth.md#the-with-statement",
  "loom.with-operation": "17-auth.md#the-with-statement",
  "loom.with-tenant-without-tenancy": "17-auth.md#the-with-statement",
  "loom.with-tenant-value": "17-auth.md#the-with-statement",
  "loom.with-tenant-override": "17-auth.md#the-with-statement",
  "loom.cross-tenant-event-raised": "17-auth.md#tenant-less-bodies",
  "loom.cross-tenant-event-ui": "17-auth.md#tenant-less-bodies",
  "loom.tenant-registry-not-constructible": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenant-context-surface": "02-systems-and-topology.md#currenttenant--the-operating-scope",
  "loom.tenant-context-gate-unmet": "02-systems-and-topology.md#currenttenant--the-operating-scope",

  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.tenancy-folded-projection-mixed":
    "10-repositories-and-queries.md#folded--keyed-by--one-event",
  "loom.tenancy-tenantless-gate": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-tenantless-ref": "02-systems-and-topology.md#tenancy-using-registry",
  "loom.tenancy-workflow-mixed-hosts": "10-repositories-and-queries.md#folded--keyed-by--one-event",
  "loom.tenancy-projection-over-scoped-workflow":
    "10-repositories-and-queries.md#folded--keyed-by--one-event",
  "loom.tenancy-projection-over-scoped-fold":
    "10-repositories-and-queries.md#folded--keyed-by--one-event",
  "loom.tenancy-filter-bypass":
    "11-capabilities-filters-stamps.md#ignoring--bypassing-a-filter-at-a-read-site",
};
