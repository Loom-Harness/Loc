# D-TENANCY-FLAT — the registry is flat; data visibility is flat; the operating org is resolved per request

**Status:** PINNED (owner rulings 2026-11-09 and 1007). Supersedes
D-TENANCY-HIERARCHY and amends D-TENANCY-REGISTRY.

**Decision.**

1. **Data visibility is flat.** A `tenantOwned` row is visible, by default, to
   its own org only — the `local` floor, `tenant_id = <operating org>`. There
   is no `deep` and no `global` level; the policy ladder keeps `local` and
   gains the rungs and row rules decided with the sharing model (D-SHARING).

2. **Rows carry only `tenantId`.** No `dataKey` field, column, stamp, index or
   event attribute. `tenantOwned` provides exactly `tenantId`, its stamp and
   its filter.

3. **The tenant registry has no hierarchy.** `is tenantRegistry` is a
   marker the `tenancy using` block writes: it adds no field. A registry row is visible to its own org only,
   plus the registry rule an author writes. Cross-org reach comes from three
   things only: a membership, a share record naming one org or one user, and
   the registry rule. An app that wants a hierarchy of orgs keeps an ordinary
   field on the registry; it has no access meaning.

4. **`organizationContext` is the operating org.** `organizationContext.org`
   is the org the request acts in: the caller's home org (the tenancy claim)
   unless the request sends `x-org-context: <org id>` naming an org the caller
   can read on the registry or holds a membership in (a refused switch is a
   403 before any handler runs). A switch to an org other than the home org
   needs `x-access-reason` and writes the access record, unless a membership
   admits it. Reads, writes and the write stamp anchor on
   `organizationContext.org`. `currentUser` is never rewritten by a switch.

5. **Removed surface.** Each is refused with a `loom.*` error naming its
   replacement:

   | Removed | Replacement |
   |---|---|
   | `allow deep on X`, `allow global on X` (read and write) | a share, or a row rule (D-SHARING) |
   | `dataKey` (field, column, stamp) | none — rows carry `tenantId` only |
   | `currentUser.orgPath`, `currentUser.rootOrg`, `organizationContext.orgPath` | `organizationContext.org` |
   | `organizationContext.ancestors` (`loom.org-context-surface`) | a membership, a share naming one org, or the registry rule |
   | the `Subtree` share grantee | a share naming one org |

6. **A deployable that does not host the registry** has no registry table; its
   switch gate admits the home org only.

7. **Data locality.** A tenant (the owning org) is the unit of data locality:
   tenant-owned data references another tenant's data only through a share
   record, the registry rung, or reference data.

**Alternatives rejected.**

- **Keep `dataKey` or an org tree** — a position-dependent reach copies the
  tree into every row or walks it on every request; the owner ruled that reach
  beyond one's own org is an explicit act.
- **A tenant-boundary flag on a platform root org** — "root-org magic"; operator
  access is an ordinary role.

**Enforced by:** `test/ir/policy-levels.test.ts`, `test/e2e/tenancy-isolation.test.ts`
