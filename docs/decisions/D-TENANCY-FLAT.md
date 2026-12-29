# D-TENANCY-FLAT — the registry is flat; data visibility is flat; the operating tenant is resolved per request

**Reference:** [ch 02 § `tenancy using <Registry>`](../language-reference/02-systems-and-topology.md#tenancy-using-registry), [ch 02 § `currentTenant` — the operating scope](../language-reference/02-systems-and-topology.md#currenttenant--the-operating-scope)

**Status:** PINNED (owner rulings 2026-11-09 and 1007). Supersedes
D-TENANCY-HIERARCHY and amends D-TENANCY-REGISTRY.

**Decision.**

1. **Data visibility is flat.** A `tenantOwned` row is visible, by default, to
   its own tenant only — the `local` floor, `tenant_id = <operating tenant>`. There
   is no `deep` and no `global` level; the policy ladder keeps `local` and
   gains the rungs and row rules decided with the sharing model (D-SHARING).

2. **Rows carry only `tenant`.** No `dataKey` field, column, stamp, index or
   event attribute. `tenantOwned` provides exactly `tenant: <Registry> id`, its stamp and
   its filter.

3. **The tenant registry has no hierarchy.** `is tenantRegistry` is a
   marker the `tenancy using` block writes: it adds no field. A registry row is visible to its own tenant only,
   plus the registry rule an author writes. Cross-tenant reach comes from three
   things only: a membership, a share record naming one tenant or one user, and
   the registry rule. An app that wants a hierarchy of tenants keeps an ordinary
   field on the registry; it has no access meaning.

4. **`currentTenant` is the operating tenant.** `currentTenant`
   is the tenant the request acts in: the caller's home tenant (the tenancy claim)
   unless the request sends `x-tenant-context: <tenant id>` naming a tenant the caller
   can read on the registry or holds a membership in (a refused switch is a
   403 before any handler runs). A switch to a tenant other than the home tenant
   needs `x-access-reason` and writes the access record, unless a membership
   admits it. Reads, writes and the write stamp anchor on
   `currentTenant`. `currentUser` is never rewritten by a switch.

5. **Removed surface.** Each is refused with a `loom.*` error naming its
   replacement:

   | Removed | Replacement |
   |---|---|
   | `allow deep on X`, `allow global on X` (read and write) | a share, or a row rule (D-SHARING) |
   | `dataKey` (field, column, stamp) | none — rows carry `tenant` only |
   | `currentUser.orgPath`, `currentUser.rootOrg`, `currentTenant.orgPath` | `currentTenant` |
   | `currentTenant.ancestors` (`loom.tenant-context-surface`) | a membership, a share naming one tenant, or the registry rule |
   | the `Subtree` share grantee | a share naming one tenant |

6. **A deployable that does not host the registry** has no registry table; its
   switch gate admits the home tenant only.

7. **Data locality.** A tenant (the owning tenant) is the unit of data locality:
   tenant-owned data references another tenant's data only through a share
   record, the registry rung, or reference data.

**Alternatives rejected.**

- **Keep `dataKey` or a tenant tree** — a position-dependent reach copies the
  tree into every row or walks it on every request; the owner ruled that reach
  beyond one's own tenant is an explicit act.
- **A tenant-boundary flag on a platform root tenant** — "root-tenant magic"; operator
  access is an ordinary role.

**Enforced by:** `test/ir/policy-levels.test.ts`, `test/e2e/tenancy-isolation.test.ts`
