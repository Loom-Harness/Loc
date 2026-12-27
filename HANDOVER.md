# Handover — EVT2 (event/workflow worker)

## Landed
- #7731 (`claude/7731-envelope-sentfrom`): on main.
- #8806 (`claude/8806-erase-per-tenant`): on main (bug train 10).

## With the merge conductor, not confirmed on main
- #5966, `claude/5966-cron-node` @ bedc3d6dc8: handed over for train 11. Cron and test-clock
  cases 10/10, runtime-role cron cases 2/2.

## #8943 workflow start once — NOT READY, take out of train 11
`claude/workflow-start-once` @ 32031208bf (claimed on the issue; ARCHC + ARCHLEAD read e4a489500c).
Behaviour: a second command start is 409 `problem.workflow-already-started`; a second start
event is skipped and logged. Node only.
Proven: new fixture and refusal ordering (mutation-proved); generated project typechecks
(`LOOM_TS_BUILD=1 LOOM_CORPUS_TSC_CASE=workflow-start-once npm run test:tsc-corpus`); five
frozen legs record a refusal (issue #8947).
BROKEN: the full node behaviour suite was never run on it. Five corpus fixtures fail because
they relied on `create` running again for a key that has an instance:
- `workflow-save-once-effects` (`recordBump`, event start fired twice)
- `workflow-send` (`Noter`, event start per credit)
- `workflow-value-object-state` (`Track`, event start per call)
  For these three the decided design is: add `on(e) by …` beside `create` for the same event.
  `workflow-send` and `-value-object-state` also run on frozen backends: check those legs
  accept `create` + `on` (`workflow-start-or-continue` is node only). If they do not, this needs
  a decision: change the fixtures' data instead, or restrict them.
- `workflow-send-start`: `startHold` after `startHolder` for one account. Expect 409 there and
  keep the balance at 32.
- `workflow-result-values`: second `startHold` on the same account wants the declared
  `Declined`. Use a second account. The 409 coming before a body's `fail` that follows a state
  write is intended (refusal sits after gates, before the first effect).
Then re-record goldens (`LOOM_WIRE_UPDATE=1`), run the whole `node run.mjs` and
`run-mikroorm.mjs`, and the full `npm test` (a run on the current head was not finished).
ARCHA3 is building a workflow-module split on top of this branch and sees the same five.

## #8345 broker listeners through the outbox relay — awaiting review
`claude/8345-broker-dead-letters-evt2` @ 402a8978e3, main merged. Sent to ARCHC; then to the
merge conductor. Proven: ir/system/hono/typescript/channels suites 25336 passed (the only two
failures were timeouts under load, passing alone); broker behaviour checks 3/3; generated
broker projects typecheck.
Left: one vitest worker exited in that run (1133 of 1134 files reported), file not identified;
the full node behaviour suite has not been run on it.

## Started, unfinished
- #8834 parked operator job: `claude/8834-parked-operator-job` @ 55ae9a15c6. #8806 is now on
  main: merge (expected conflict: imports in `reactor-principal-checks.ts`, keep both), test,
  get ARCHC review, hand to the merge conductor.

## Not started — free to reassign
- #8929 rabbit consumer spends retries during a database outage (suggestion: on
  `DatabaseUnavailable` wait, leave unacked). Builds on `claude/bug15-broker`.
- #8300 relay lanes: failing tests on `claude/8300-relay-lanes-tests` @ 7aba61f6a9. Waits on
  #8825; stacks on ARCHB10's bridge branch and `claude/8919-delivery-retries`. Tell ARCHB4 which
  files before building. No schema or wire change.

## Filed while working
#8946 (no command form of `on`), #8947 (frozen backends re-run `create`).
