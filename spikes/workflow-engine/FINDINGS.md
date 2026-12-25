# A dynamic workflow engine as a Loom module

Users draw flows at run time (steps, links, conditions, approvals, delays, joins) and the engine runs them. No upstream: the question is whether such an engine can be an ordinary Loom module, with nothing added to the language, and what Loom is worth against TypeScript written by hand. Loom: `main` @ `9460a6f12`. Target: node.

## Result

- **Parses:** 0 errors, 1 warning (development login). **`tsc --noEmit`:** clean.
- **Runs:** 8 `test e2e` scenarios pass. Five seeded faults (join opens on the first branch, half-met join ignored, one branch counted twice, approver ignored, stale variable read) each fail the scenario that covers the rule.
- **Under load:** two replicas on one Postgres 16, 25 runs of 8 branches finished at once. All runs end correctly as generated, with one replica killed (`SIGKILL`), and with cancels.
- **Size:** 313 model lines, 235 scenario lines, 13 lines for the fake worker (comments and blanks excluded).
- **Not run:** OIDC sign-in, a real outside worker (`fake-actions.ts.txt` only counts starts), a UI, other backends, a flow with hundreds of steps.

**Verdict.** Yes, the engine is a module. Delivery, retry, ordering and crash recovery come from generated code. The rules, and the races between them, remain the author's job. An engine core reads better by hand, and an escape hatch lets it be: see the hatch variant.

## Design points worth copying

- **One place completes a run.** `Run.leave` is sent once per done task. With nothing open, a run is complete only if it reached an end and left no join half met.
- **Stopping a run drops its open tasks in the same transaction** (`DropOpen`). Doing it in a reaction to an event leaves a window in which work is still accepted.
- **A join counts distinct sources**, so a loop that brings one branch twice does not open it.
- **Long work** is started by a port call and finished by a command, because a port call is limited to ten seconds.
- **Publishing marks first and checks after.** Every edit changes the flow's row (`edits`), so an edit and a publish cannot both succeed.
- **The api lists its routes by hand**, so commands only the workflows send have no route. The cost: the operator routes for `DeadLetter` must be listed too, and nothing warns when they are missing.

## Against hand-written TypeScript

An agent that had not seen this model wrote a first version in TypeScript from `SPEC.md` (Fastify, Kysely, pg) and stopped there. It is one sample, by a strong author, and the spec was written after this model, so it already answers questions that Loom had raised.

| | Loom | TypeScript, first version |
|---|---|---|
| Hand-written lines | 326 | about 1,400 |
| Acceptance scenarios | 8 of 8 | 8 of 8 |
| Probe of gates, permissions, state and input (`probe.mjs.txt`) | 67 of 71 | 69 of 71 |
| Step added while publishing, before the fix | **60 of 60 slipped in** | 0 of 60 |
| Same, now | 0 of 60 | 0 of 60 |
| Work accepted after a cancel or a reject, before the fix (`late.mjs.txt`) | **20 of 20** each | 0 of 20 each |
| Same, now | 0 of 20 | 0 of 20 |
| Load check, 200 finishes | 8 to 11 s | about 2 s |

Loom's misses: three come from the development login, which treats an unsigned caller as a built-in user, and one is #8258. The TypeScript misses: open `/metrics`, and one that comes from the probe assuming a permission name.

A reviewer who read both without running them found no defect in the TypeScript version and preferred it for this module, because an interpreter wants one lock and one transaction. For a product of many ordinary modules the reviewer preferred Loom, with engine-like cores written by hand.

A second agent got only a ten-line brief and planned a first version, without code. It reached the locking, the role checks, the 409s, crash recovery and safe migrations unprompted. It left out or postponed approval time limits, loops, metrics, parked deliveries, OpenAPI, request ids and security headers. That is a large gap: two features users would ask for, and most of what it takes to operate the engine. The Loom version has all of it, and only the time limits and loops cost model lines. So the spec, not the author, put these into the TypeScript version, and a comparison from a plain brief would favour Loom more. A plan also promises more than first code delivers.

## Young platform, or design?

- **Fixable without changing the design:** every bug in the table below, list append, `match` on an enum, a diagnostic for a check that a concurrent change can outrun, and a retry in place of a 500 under `serializable`.
- **By design:** reactions are asynchronous, so a rule that spans aggregates is either eventually consistent or gathered by the author into one block. Conflicts are detected and retried, not queued behind a lock. A pure function over a graph in memory is not a natural shape in the model; it belongs in a hatch.

## The hatch variant

`model-hatch.ddd.txt` puts the engine core into one hand-written function, `follow-handler-impl.ts.txt`, through `commandHandler Follow(cmd: Closed) … extern`. Everything else stays in the model.

| | All in the model | Core in a hatch | TypeScript, first version |
|---|---|---|---|
| Model lines | 313 | 260 | |
| Hand-written TypeScript | 13 | 75 | about 1,400 |
| Load check | 8 to 11 s | about 6 s | about 2 s |

It passes the same scenarios, load checks, race checks and probe (67 of 71). The hatch gets typed repositories inside the handler's transaction, so the rules are a pure function and all their writes commit together.

- **No row lock.** `ctx` carries repositories, not a database handle. The run's row version does the job: of two overlapping calls the later fails, and the queue delivers it again. This variant runs the core behind an event for that reason; the next section does without.
- **It is still asynchronous.** The run must count tasks whose closing has not been followed yet. The first draft counted waiting tasks, as the TypeScript version can, and failed every run in the load check.

## One step, one transaction

`model-one-step.ddd.txt` uses the same hatch but no event for a run's own progress. `BeginRun`, `Finish` and `Approve` are workflows that send the person's or worker's command and the engine's command together, so both commit or neither does. Time limits, delays and the outside worker still go through the queue. It needs no new language, and it passes the same scenarios, probe, race, cancel and crash checks.

| Two replicas, 25 runs of 8 tasks | Through the queue | One step | One step, server retries | TypeScript |
|---|---|---|---|---|
| A run with nothing to wait for (median) | 552 ms | 34 ms | 37 ms | 17 ms |
| The same with three hanging workers | over 50 s | 34 ms | not measured | 16 ms |
| All 200 tasks finished at once: all runs ended | 5.9 to 6.6 s | 3.3 to 3.8 s | 2.8 to 3.4 s | 2.0 to 2.1 s |
| Finishes that met a conflict, all at once | 0 | 83 to 91 of 200 | 0 | 0 |
| Finishes that met a conflict, spread over 10 s | 0 | 3 of 200 | 0 | 0 |

- **Conflicts reach the caller.** A finish that loses a race answers 409 and must be sent again, at most four times here. "Server retries" is a loop added by hand to the generated code: up to ten tries on a version conflict, five retries used at most (see #6506).
- **Order matters.** The first draft changed the task before the run while a cancel did the reverse. That gave 24 deadlocks, some answered with 500 (#8430). Every block now changes the run first, through `VisitRunCommand`. The compiler does not point this out.
- **Much of the queue's delay is a setting.** The relay sleeps 500 ms between passes and takes at most 50 rows per pass, also when more are waiting. With 1,000 rows per pass the hatch variant's load check fell from 4.6 to 5.6 s to 3.0 to 3.8 s.

## On a newer compiler

The models here are written for `9460a6f12`, which checks the row version on every save. A newer compiler does so only for an aggregate that says `is optimisticallyConcurrent`. Without it on `Flow`, `Run` and `Task`, the one-step variant loses updates: 49 of 50 runs in the load check never ended, on `b2ee7067f`, and the compiler gave no hint. With it all 50 ended. The generated command names also lose their `Command` suffix there, and the tests are written differently.

One finish sends 69 statements where the TypeScript version sends 14, and takes 11.6 ms against 3.6 ms. The generator loads and saves the same row once per command and rewrites unchanged lists.

## Second review

A second reviewer, given the first three without earlier conclusions, ranked them for this module: TypeScript, hatch variant, all in the model. For thirty modules with a few engines: hatch variant, TypeScript, all in the model, once the relay stall is fixed.

## Gaps and bugs

| Issue | What |
|---|---|
| #5815 | A check on another aggregate (`exists` in a create gate) is outrun by a concurrent change; no diagnostic. Measured above |
| #5904 | A list cannot be appended to a list; each task adds one batch and a variable is read from the newest |
| #5824 | `match` has no form for an enum subject, so a new operator would fall into `else` |
| #3380, #6275 | No `for` in an operation, nor over a list on an aggregate; steps and links are aggregates |
| #3844 | A command cannot be marked internal; leaving out its route does it |
| #8219 | A workflow cannot answer an aggregate; it answers the id |
| #8217 | A resource named like a field shadows it in a criterion |
| #8254 | A null check is not seen inside `minutes(…)` |
| #8255 | A route written on a workflow's default path is dropped |
| #8256 | Two replicas starting together on an empty database: one can crash |
| #8257, #8261 | `[EnumA, EnumB].contains(x)` and `<` on two `string?` generate code that does not typecheck |
| #8300 | One hanging port call stalls the whole replica |
| #8258 | A long text in a unique field answers 500 |

Boundaries of the language, not filed: free-form expressions typed by users cannot be evaluated, and the inside of a `json` value cannot be read. Conditions are typed rows with a fixed set of operators; several on one link mean "and".

## Known limits of the model

- Anyone signed in may cancel any run, and there is no tenancy; the `agenticos` spike covers that ground.
- One timer tick wakes at most 500 due tasks.
- A port call that hangs holds up every other delivery of that replica (#8300). With three hanging calls, an unrelated run did not end within 50 s (`stall.mjs.txt`); the TypeScript version was not affected.
- A cancel can be refused with a version conflict while the run goes on: 1 of 60 in each Loom variant, 0 of 60 in TypeScript. The caller has to send it again.
- In the hatch variant `inputs` also collects the outputs, so a reader of the run sees both.
- A time limit ends the run through an event, so work may be accepted for a moment after it.
- Discarding a parked engine event leaves its run open; an operator should retry it instead.
- Two edits of one flow at the same moment: one may be refused with 409.
- Starting work is at least once: the adapter must honour the `idempotencyKey` it receives.

## Running it

```bash
mkdir -p /tmp/wf/out/d/adapters && cp spikes/workflow-engine/model.ddd.txt /tmp/wf/model.ddd
cp spikes/workflow-engine/fake-actions.ts.txt /tmp/wf/out/d/adapters/fake-actions.ts
node bin/cli.js generate system /tmp/wf/model.ddd -o /tmp/wf/out
```

The hatch and one-step variants also need `follow-handler-impl.ts.txt` as `out/d/flows/follow-handler-impl.ts`.

`load.mjs.txt`, `race.mjs.txt`, `late.mjs.txt` and `probe.mjs.txt` talk plain HTTP, so they judge any implementation of `SPEC.md`.
