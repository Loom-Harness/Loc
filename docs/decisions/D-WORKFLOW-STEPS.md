# D-WORKFLOW-STEPS — a workflow sends commands, one transaction per block

**Status:** decided by the owner, 2026-11-22; steps moved to a later language version by the owner, 13 Dec 2026: "move steps to v2".

**Question.** How does a workflow change aggregates in other handlers, and
what commits when?

**Decision.** A workflow SENDS a `command` (or `query`) record to the record's
one handler: `send X { … }`, `let r = send X { … }`. Every block of a workflow
(`create`, `on(e) by key`, `on(cmd) by key`) is one transaction: the sends into
the workflow's own database, the state write and the outbox rows of its `emit`s
commit together. A send is delivered now when the deployable hosts the target
context on the sender's storage; a send to another storage of the same
deployable cannot join the block's transaction and is refused
(`loom.workflow-step-cross-storage`). A sent command's `requires` is checked against the workflow's
caller, or the system principal for a reaction. A command `create` that sends a command is `transactional`, so its sends roll back with the body (`loom.workflow-implicit-transaction`). A workflow's earlier read is
not version-checked against the handler's write: the handler re-reads the row,
so a decision that must hold at the write is guarded by the handler's own
preconditions.

There are no steps in `version 1`: `step`, `undo` and `final` are refused, and a
process of several stages is a chain of reactions. Compensation is an explicit
reaction to the failure event; an outside API call sits inside a reaction, a
durable listener retried with backoff and then dead-lettered; waiting for a
webhook is an `on(e) by key` reaction. A start answers `create`'s result, with
no `202`, no `Location` and no run. Steps return in a later language version.

The facts live once in `src/ir/plan/` and the validators are
`src/ir/validate/checks/workflow-send-checks.ts` and the `send` arm of
`src/language/validators/stmt-placement.ts`.

**Enforced by:** `test/ir/workflow-send.test.ts` (the send checks and the refusal of `step`, `undo` and `final` as `loom.workflow-steps-later-version`), `test/system/workflow-plan-census.test.ts`, and the corpus fixture `test/fixtures/corpus/workflow-send.ddd` with its wire golden
