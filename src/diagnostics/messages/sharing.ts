// The `sharing` family of the diagnostic-message catalog: rows shared between tenants, partnerships and access records.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["access", "partnership", "share", "shareable"] as const;

export const messages = {
  "loom.share-create-ungated": (p: { source: unknown; aggregate: unknown; record: unknown }) =>
    `\`${p.source}\` grants write on '${p.aggregate}' through '${p.record}', so creating a ` +
    `'${p.record}' row grants write.  Every \`create\` of '${p.record}' must require that the ` +
    `creator may write the shared row: \`requires exists ${p.aggregate} for write as x where ` +
    `x.id == <param>\`.`,
  // ----------------------------------------------------------------------
  // `shareable` (D-SHARING) — src/macros/expander.ts and
  // src/ir/validate/checks/policy-scope-checks.ts
  // ----------------------------------------------------------------------
  "loom.shareable-no-tenancy": (p: { name: unknown }) =>
    `aggregate '${p.name}' is \`shareable\`, but the system declares no \`tenancy using <Registry>\` block: ` +
    `a share names its grantee by registry tenant, and visibility beyond one's tenant needs a tenant to start from.  ` +
    `Declare the tenancy, or drop \`has sharing\`.`,
  "loom.shareable-no-share": (p: { name: unknown; share: unknown }) =>
    `aggregate '${p.name}' is \`shareable\`, but its context has no share aggregate '${p.share}' with a \`revoke\` ` +
    `operation, so nobody can share a row and \`allow share on ${p.name}\` gates nothing.  Write \`has sharing\` ` +
    `on '${p.name}' to add it, or drop \`is shareable\`.`,
  "loom.share-partners-not-partnership": (p: {
    name: unknown;
    partners: unknown;
    registry: unknown;
  }) =>
    `aggregate '${p.name}' is shared with \`partners: ${p.partners}\`, but '${p.partners}' is not the tenancy's ` +
    `partnership: two tenants are partners by the rows of the aggregate \`partnership using\` binds.  Write ` +
    `\`partnership using ${p.partners}(manage: <permission>)\` in the \`tenancy using ${p.registry} { … }\` block, or ` +
    `drop \`partners:\` to share inside the tenant.`,
  "loom.shareable-not-tenant-owned": (p: { name: unknown }) =>
    `aggregate '${p.name}' is \`shareable\` but not \`tenantOwned\`: its rows are already visible to every ` +
    `caller, so a share opens nothing.  Add \`is tenantOwned\`, or drop \`has sharing\`.`,
  // ----------------------------------------------------------------------
  // `partnership` — src/macros/stdlib/partnership/partnership.macro.ts
  // ----------------------------------------------------------------------
  "loom.partnership-no-tenancy": (p: { name: unknown }) =>
    `aggregate '${p.name}' is a \`partnership\`, but the system declares no \`tenancy using <Registry>\` block: ` +
    `a partnership joins two tenants, and without a tenancy there are none.  Declare the tenancy, or drop the partnership.`,
  "loom.partnership-not-bound": (p: { name: unknown; registry: unknown }) =>
    `aggregate '${p.name}' applies \`partnership\` by hand.  A partnership is a binding of the tenancy: write ` +
    `\`partnership using ${p.name}(manage: <permission>)\` in the \`tenancy using ${p.registry} { … }\` block, and drop \`has partnership\` from the aggregate.`,
  "loom.partnership-not-tenant-owned": (p: { name: unknown }) =>
    `aggregate '${p.name}' is bound by \`partnership using\` but is not \`tenantOwned\`: a partnership is one row ` +
    `in each of the two tenants.  Add \`is tenantOwned\` to '${p.name}'.`,
  // ----------------------------------------------------------------------
  // The built-in `AccessRecord` — src/macros/expander.ts
  // ----------------------------------------------------------------------
  "loom.access-record-builtin": (p: { name: unknown }) =>
    `'${p.name}' is written \`is accessRecord\`, but the access record is built in: \`AccessRecord\` exists ` +
    `in the tenancy registry's context wherever the registry rung lets a caller switch into a foreign tenant, and ` +
    `the switch gate writes it.  Drop the declaration and gate its read: \`policy { read AccessRecord requires … }\`.`,
  "loom.share-host-bypass": (p: {
    deployable: unknown;
    projection: unknown;
    aggregate: unknown;
    context: unknown;
  }) =>
    `deployable '${p.deployable}': projection '${p.projection}' reads the shareable aggregate ` +
    `'${p.aggregate}', but '${p.deployable}' does not host its context '${p.context}' — the read ` +
    `would query the table directly, past the share rules (and the rest of its read scope) that ` +
    `only its host applies.  Host the projection on the deployable that serves '${p.context}', ` +
    `or read '${p.aggregate}' through that deployable's api.`,
} satisfies Record<string, MessageEntry>;
