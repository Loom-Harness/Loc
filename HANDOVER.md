# Handover — EVT2 (event/workflow worker), final

Heads checked against main @ a8040e5fa: all three open branches below merge cleanly.

## Landed
- #7731 (`claude/7731-envelope-sentfrom`): on main.
- #8806 (`claude/8806-erase-per-tenant`): on main.
- #5966 (`claude/5966-cron-node`): on main.

## #8943 workflow start once — with the coordinator for train 12
`claude/workflow-start-once` @ 7bd29c5d6 (includes ARCHA3's behaviour-script fixes and main
through train 11b). A second command start is 409 `problem.workflow-already-started`; a second
start event is skipped and logged. Node only; frozen legs record a refusal (#8947).
Proven: full fast suite green on 0eb015cc4 (the head before the last main merge). After that
merge: tsc, lint, test typecheck, ten behaviour cases and the push preflight; the full suite was
not rerun.
Note for #8947: the frozen backends also do not take `create` + `on` for one event (dotnet,
java, elixir fail to build; python runs both), so shared fixtures avoid that pair. Frozen elixir
also fails `--warnings-as-errors` on a stateless reactor that never reads its event.

## #8834 parked operator job — to the fresh reviewer, with #8345
`claude/8834-parked-operator-job` @ ea35f3d1e, main merged (through ea2b5ae31).
Proven: tsc, test typecheck, behaviour case `park-stamp`, generated-project tsc. Full fast suite
on 76b96d474: 59957 passed, 2 failed. One was a new name (`Parked`) missing from the node
reserved-name census, fixed in ea35f3d1e (census green; a model with a type `Parked` compiles).
The other, `playground-feature-examples` erp, timed out under load and passes alone. The full
suite was not rerun on ea35f3d1e.

## #8345 broker listeners through the outbox relay — to the fresh reviewer
`claude/8345-broker-dead-letters-evt2` @ 402a8978e. Proven: ir/system/hono/typescript/channels
suites 25336 passed (the two failures were timeouts under load, passing alone); broker behaviour
checks 3/3; generated broker projects typecheck.
Left: one vitest worker exited in that run (1133 of 1134 files reported), file not identified;
the full node behaviour suite has not been run on it. Main has moved a lot since.

## Not started — free to reassign
- #8929 rabbit consumer spends retries during a database outage (suggestion: on
  `DatabaseUnavailable` wait, leave unacked).
- #8300 relay lanes: failing tests on `claude/8300-relay-lanes-tests` @ 7aba61f6a. Waits on
  #8825; stacks on ARCHB10's bridge branch and `claude/8919-delivery-retries`. No schema or
  wire change.

## Filed or seen while working
#8946 (no command form of `on`), #8947 (frozen backends re-run `create`). #8529 (already open):
the reserved-type-name compile proof fails on every name, so admitted names are not proven.

## Working note
The full fast suite took about three hours on a 4-core sandbox; run it detached
(`setsid nohup`), since a background command is stopped after two hours.
