# A dynamic workflow engine as a Loom module

Users draw flows at run time (steps, links, conditions, approvals, delays, joins) and the engine runs them. No upstream: the question is whether an engine like the one in AgenticOS or n8n can be an ordinary Loom module, with nothing added to the language. Loom: `main` @ `6121e7f14`. Target: node.

## Result

- **Parses:** yes, 0 errors, 2 warnings (development login; an unused port result).
- **Generates, `tsc --noEmit`:** yes, clean. 77 TypeScript files.
- **Runs:** 8 `test e2e` scenarios pass on PGlite. One is marked `GAP:` and pins behaviour the engine should refuse (G1). Four seeded faults (join fires on the first branch, stale variable read, approver ignored, published flow editable) each fail the scenario that covers the rule.
- **Under load:** two replicas on one Postgres 16, 25 runs of 8 branches, every branch finished at once: see question 3.
- **Not run:** OIDC sign-in, a real outside worker (`fake-actions.ts.txt` only counts starts), the UI, other backends, a flow with hundreds of steps.
- **Size:** 295 model lines, 200 scenario lines, 13 hand-written lines for the fake worker (comments and blanks excluded).
- **Refusals:** F 9, E 4, W 5, M 2 (fixed by knowledge, existing gap, new gap with a workaround, misleading).

**Verdict.** Yes: the engine is a module, and the hard part, concurrency and delivery, comes from the generated code instead of the model. What the model pays for is data shape: variables are typed rows instead of free JSON, and anything a workflow loops over must be its own aggregate. G1 needs a fix or a fronting service before real use.

## The three questions

**1. Can conditions that users write be evaluated over run data? Yes, for a fixed set of operators.** A condition is a value object (`variable`, `op`, `text` or `number`), and `Run.admits` is a plain function over lists. Free-form expressions typed by a user cannot be evaluated: Loom has no expression evaluator at run time, and `json` values cannot be read inside the model. Nested and/or groups were not tried; several conditions on one link mean "and", several links mean "or".

**2. Can a step take longer than the ten-second port limit? Yes.** `Dispatch` calls the port to start the work, the task stays `Waiting`, and the worker later calls `finish` with its outputs. A minute timer fails a task past its limit, and the same timer drives delays. Starting is at least once: the port call sits inside the reaction's transaction, so an adapter must honour the `idempotencyKey` it receives.

**3. Does a join stay correct when branches finish together? Yes, by two independent layers.** The outbox delivers one run's events in order, and saves check a row version, so a clash is retried.

| Load (25 runs × 8 branches, 2 replicas) | Outcome |
|---|---|
| As generated | 25 completed, exactly one join each |
| One replica killed (`SIGKILL`) with 375 deliveries queued | 25 completed, exactly one join each |
| Every run cancelled while its branches finish | 25 cancelled, no cancel lost |
| Control: ordering removed from the generated code | 25 completed; one delivery needed a retry |
| Control: ordering and version check removed | **4 of 25 runs hang**, so the check can fail |

The model holds none of this. It does hold the counting: `Run.open` counts open tasks, and at zero the run has completed or no step could follow, so a dead end or an unmeetable join fails the run instead of hanging it.

## Refusals, classified

| # | Kind | Diagnostic | Outcome |
|---|---|---|---|
| 1–4 | knowledge | `link`, `expect`, `from`, `to` as names | reserved words; renamed |
| 5 | knowledge | `function` in a context | belongs in the aggregate or at file level |
| 6 | knowledge | `match` as an operand of `&&` | moved into its own function |
| 7 | knowledge | roles used in a gate | need the `roles { }` and `permissions { }` catalogues |
| 8 | knowledge | `every: 1m` on a timer | `cron:` |
| 9 | knowledge | list read in a scenario stops at the first page | pass `pageSize` |
| 10 | known gap | `loom.workflow-foreach-source` over a list on an aggregate | #6275; steps and links are aggregates |
| 11 | known gap | an operation only a workflow may call | #3844, see G1 |
| 12 | known gap | a write gated by `exists` hangs in a `transactional` workflow on PGlite | #8111; `StartRun` and the copies are plain workflows |
| 13 | known gap | `for` in an operation | #3380 |
| 14 | new gap | append a list to a list | #8218, see G2 |
| 15 | new gap | no diagnostic; a filtered read misses a row the body created | #8216, see G3 |
| 16 | new gap | a workflow cannot answer an aggregate | #8219; answers the id |
| 17–18 | new gap | reading inside `json`; evaluating a stored expression | typed rows and a fixed operator set; not filed, a boundary of the language and not a defect |
| 19 | misleading | `Operator '==' cannot compare 'state' with 'TaskState'` | #8217: a resource named `state` shadowed the field |
| 20 | misleading | the refusal in 16 lists aggregates as supported | #8219 |

## Gaps

- **G1. The engine's own commands are public (#3844).** `Run.begin` and `Step.awaitBranches` exist for the workflows, and the API serves them too. Any signed-in user can start a run at any step and so skip an approval, and a designer can change the branch count of a published step. The `GAP:` scenario pins both. Commands that only reactions call are safe, because they can require `currentUser.isSystem`; a workflow that a person starts runs as that person, so its helpers cannot.
- **G2. Lists do not concatenate (#8218).** Task outputs could not be added to the run's variables, so each task adds one batch and a variable is read from the newest batch. That happens to give a history of values.
- **G3. A workflow's filtered read misses its own new rows, silently (#8216).** Copying a flow in one workflow produced the steps and no links, with a success answer. The model copies in two calls, and a failure between them leaves a half-copied draft.

## Known limits of the model

- A loop with no delay in it runs forever; there is no step budget.
- A join counts arrivals, not distinct branches, so a loop that enters one branch twice can meet it early.
- Anyone signed in may cancel any run, and there is no tenancy; the `agenticos` spike covers that ground.
- One timer tick wakes at most 200 due tasks.

## Better than writing it by hand

- Retry, ordering, deduplication and crash recovery needed no line of model code.
- Approval by a role stored in the flow is one gate: `requires currentUser.role == approver`.
- `settle` and `advance 11m` test delays, timeouts and loops without waiting.

## Running it

```bash
mkdir -p /tmp/wf && cp spikes/workflow-engine/model.ddd.txt /tmp/wf/model.ddd
node bin/cli.js scaffold /tmp/wf/model.ddd -o /tmp/wf/out
cp spikes/workflow-engine/fake-actions.ts.txt /tmp/wf/out/d/adapters/fake-actions.ts
node bin/cli.js generate system /tmp/wf/model.ddd -o /tmp/wf/out
```

`load.mjs.txt` is the load check; its header says what it expects.
