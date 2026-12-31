# D-TENANCY-REGISTRY — registry named in `tenancy using X` + a `tenantRegistry` capability

**Reference:** [ch 02 § `tenancy using <Registry>`](../language-reference/02-systems-and-topology.md#tenancy-using-registry)

**Status:** PINNED — **amended by D-TENANCY-FLAT** (owner ruling, 2026-11-09): the capability provides no `dataKey` and no path stamp, and `parent` is an ordinary mutable field: a move is an author-written operation. The `tenancy using` block writes the marker on its registry, and a hand-written `is tenantRegistry` is refused (`loom.tenant-registry-authored`).

**Problem.** The tenant registry (the `Organization`/`Tenant` aggregate) can't be
plain tenant-scoped (it is created before its own tenant context exists, and is
self-keyed with no `TenantId` column) nor shared data (that would leak every
tenant). An early draft made it a `platform` aggregate mode.

**Decision.** The registry is a **system-level fact** named by the
`tenancy using Organization` block in the subdomain that declares it. It carries an explicit, unfoldable **`implements
"tenantRegistry"` capability** that **provides** an immutable self-referential
`parent: Self id?` + a server-owned `dataKey` path + the path-stamp — fields come from
the local capability, never injected by the distant `tenancy using` block
(verify-don't-inject). Loom **verifies** cardinality (exactly one
`tenantRegistry`) + the `tenancy using …` cross-link + that the claim field
named by the deployables' `tenant: user.<claim>` exists — **not**
field-conformance (the capability provides the fields by construction).
**Reparent is out of scope** (immutable `parent` ⇒ permanent paths; rare tenant
moves are an offline migration).

**Affects.** `multi-tenancy-design-note.md` R1/R5; `typed-capabilities.md` (the
`tenantRegistry` worked case).

**Enforced by:** `test/ir/tenancy-checks.test.ts`, `test/system/tenant-registry-flat.test.ts`, `test/macro/registry-marker.test.ts`
