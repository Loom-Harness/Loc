# D-TENANCY-DEFAULT — no silent default; tenant data is named, everything else is shared

**Reference:** [ch 17 § Tenancy — `tenancy using <Registry>`](../language-reference/17-auth.md#tenancy--tenancy-using-registry)

**Status:** PINNED.

**Problem.** A fail-closed *silent* default ("unmarked ⇒ `tenantOwned`") would
have Loom implicitly attach the `tenantOwned` capability, injecting the
`tenantId` field, its stamp and its filter — the distant-injection magic the
capability model forbids.

**Decision.** **No silent default.** In a tenant system an aggregate
is tenant data only when it carries `tenantOwned`: applied to a whole context by
`context X has multitenancy { … }` (every aggregate and event of the context),
or written `is tenantOwned` on one aggregate or event. The registry is its own
stance. Every other aggregate is **shared data**, read by every tenant, and takes
no marker. Fields only ever come from an explicit, unfoldable capability or
macro. Grouping tenant data by context makes the stance a decision taken once
per context, visible in the context header, rather than one repeated on every
aggregate.

**Affects.** `multi-tenancy-design-note.md` R3 (supersedes original decision #2's
silent-default *mechanism*); [`tenancy.md`](../tenancy.md#tenant-data-and-shared-data-the-safety-story).

**Enforced by:** `test/ir/tenancy-checks.test.ts`
