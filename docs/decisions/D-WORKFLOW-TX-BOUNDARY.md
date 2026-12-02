# D-WORKFLOW-TX-BOUNDARY — a workflow command writes once, at its end

**Status:** decided by the owner; the first answer (each save commits on its own
unless the workflow is `transactional`) is replaced by the unit-of-work ruling.

**Question.** When a workflow command without `transactional` fails part-way, do
the writes it already reached stay, or does the whole command keep nothing?

**Options.** (a) every save commits on its own where the body reaches it;
(b) the body works in memory and writes once, at its end, in one short
transaction; `transactional` holds that transaction from the first read.

**Decision.** (b). **The rule, stated once:** a workflow's command body writes at
ONE write point (the plan's `workflowWritePoint`,
`src/ir/plan/workflow-write-point.ts`).  Its state row, every aggregate change
and the outbox rows of its durable `emit`s commit there together; nothing is
written before it, so a failure anywhere keeps nothing of the body's own.  A
workflow without `transactional` (`end`) stages every write it reaches — a loop
iteration's or a branch's change, a parent created ahead of its children, a
delete — and writes them in that order inside one transaction opened at its end.
A `transactional` workflow (`held`) holds the transaction from its first read,
at its level.  What the body sends is a child scope with its own commit: a lone
`send` and a `step` block that commit on their own stay committed when the body
later fails, and their `undo` runs.  A workflow whose `create` answers an
expected failure (`T or E`), or that re-checks a held row's write scope, must
hold its transaction, so without the keyword it is refused
(`loom.workflow-implicit-transaction`).  Each `on(...)` handler is always its
own transaction.  A live backend renders the write point and no fact of the
saves-where-reached route (the `write-point` rule of
`test/system/workflow-plan-census.test.ts`); a frozen backend, which saves where
the body reaches each write, refuses a workflow whose loop or branch writes
(`loom.target-frozen-unsupported`, `write:endCommit@workflow`).

**Rationale.** A retry is safe only when a failed run kept nothing.  Writing once
at the end keeps the transaction short — no lock is held across the body's reads,
ports or sends — and still makes the body all-or-nothing; `transactional` is the
visible choice when the reads must hold until the commit.

**Proof.** `test/fixtures/corpus/workflow-end-commit.ddd`: a branch, a loop and a
delete each reach a write and then fail; nothing is kept, and the
`transactional` twin keeps nothing either.  `test/fixtures/corpus/workflow-end-commit-state-row.ddd`:
a failed stateful run keeps no row and no instance.  `test/behavioral/delivery-relay.mjs`
(end-commit): the commit itself fails after the staged writes and the outbox rows
ran, and nothing persists or is delivered.

**Enforced by:** `test/fixtures/corpus/workflow-end-commit.ddd`, `test/fixtures/corpus/workflow-end-commit-state-row.ddd`, `test/fixtures/corpus/workflow-tx-continuation.ddd`, `test/system/workflow-plan-census.test.ts`
