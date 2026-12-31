# D-REF-ADMISSION — a request-supplied reference to tenant-owned data resolves under the target's read scope

**Reference:** [ch 02 § Reference admission](../language-reference/02-systems-and-topology.md#reference-admission)

**Status:** owner rulings, 2026-11-13; applied on all five backends.

**Decision.** A persisted `X id` whose target is `tenantOwned` is probed at
the repository save, inside the write transaction, under the target's read
scope (`src/ir/plan/ref-scope.ts`). A miss is refused exactly like a reference
to a row that does not exist. A shared target (no `tenantOwned`) and the tenancy registry
are checked by the foreign key alone: a row may name another tenant (a share's
grantee). A target in another context of the deployable is checked too: by the
same probe on the writer's storage, through the producer's read port
(`src/ir/plan/read-port.ts`) on another one. A `tenantOwned` target the
deployable does not host cannot be checked: `loom.tenancy-ref-unresolvable` is
an error under `enforcement: denyByDefault` and a warning under `opt`.

**Which references a save probes** (owner ruling, 2026-12-24). A save probes
only the references it sets or changes; a create probes all of them. A value
the stored aggregate already holds in the same field (its root column, its
pivot rows, or the rows of the contained part) is not probed: it is not
request-supplied, and probing it would make a row uneditable for a caller who
cannot, or can no longer, read what it points at, with a refusal naming a
reference the request never sent. The stored values are read inside the save
and scoped to the aggregate's own rows, so a value another row or another field
holds admits nothing: changing a reference to a row outside the read scope is
refused. The frozen backends probe every reference on every save.

**Workflow state, stored events and folded rows** hold references as well. Their save
checks them under the same scope (`stateReferences`). For a request the answer is an
aggregate's; for a reaction, whose event may name a row deleted since, a missing
row is admitted and only a row of another tenant is refused. A target the
deployable does not host gets the same diagnostic as an aggregate's reference. An
event-sourced aggregate is checked by the events it stores, whether or not a state
field keeps the reference. An id counts as held when any event of the stream named that
target by it, whichever field did. A frozen backend refuses a stored event, a
workflow's state or a folded row that it would have to probe.

**Value objects.** A reference inside a value object a record stores is a
reference of that record, checked by the same rules wherever the value object
is stored. The database holds no foreign key for one inside a list of value
objects, so its save asks whether a shared row exists. `unchecked` on the value
object's field opts it out. A frozen backend refuses one it would have to probe.

**Why.** Admission under the read scope reuses the restriction every read of
the target already applies (the tenant floor on the operating tenant, row rules,
shares, `deny`), so the probe and the reads cannot disagree, and the refusal is
no existence oracle. A strict model must not compile with a write it cannot
check.

**Consequence.** Pinned by the isolation e2e's `assertReferenceAdmission` rung
(every backend), `test/system/ref-admission-census.test.ts`,
`test/ir/ref-scope-checks.test.ts`, and, for unchanged references, the corpus
fixture `foreign-id-check`.

**Enforced by:** `test/e2e/tenancy-isolation.test.ts`, `test/fixtures/corpus/foreign-id-check.ddd`, `test/fixtures/corpus/stream-references.ddd`, `test/fixtures/corpus/value-object-reference.ddd`, `test/ir/frozen-state-references.test.ts`, `test/ir/ref-scope-checks.test.ts`, `test/system/ref-admission-census.test.ts`
