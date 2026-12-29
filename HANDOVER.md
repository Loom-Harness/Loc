# Handover: field rules in every kind of body

Branch `claude/field-rules-everywhere`, head `2bb2031102`. It merges into main
`23dce58aa2` without a conflict. PARTOPS opens the pull request, together with
`claude/called-operation-gates`; CI there runs the suites on the merged tree.

## What changed

- `src/ir/enrich/mask-flow.ts` and `src/ir/plan/mask-{refusals,stores,unique}.ts`:
  every callable has one summary, `create` bodies, domain services, observers and value
  objects included. A value object read whole reads each of its fields.
- "One call" means one request: a handler or workflow that chains operations is followed
  like one body, and its gate stands ahead of the first write.
- A partial update, a row found by a criterion and a `unique` rule follow their fields.
- `docs/auth.md` describes all of these, and what `exposed(…)` accepts.
- `test/support/rule-flow/`: the property test writes these kinds of bodies and requests
  and compares lists, paging, headers, the live event stream and audit reads. It boots
  Drizzle and MikroORM.
- A `secret` may decide whether a request is refused, as `docs/auth.md` says; the test
  counts such a trial as `decided`.

## Proof

The random runs and unit shards 1 to 9, 11 and 12 ran on `a17b0aed67`. The one later
commit drops three `export` keywords; the other rows ran on `2bb2031102`.

| Check | Result |
|---|---|
| Unit suite, 12 shards | all pass (shard 10 after that commit, which fixes its one failure) |
| Requests on Drizzle, seed 111, count 3000 | 1057 run, 1937 refused, 6 invalid, 0 broken |
| Requests on MikroORM, seed 112, count 1000 | 385 run, 614 refused, 1 invalid, 0 broken |
| Bodies, seed 113, count 2000 | 1084 run, 899 refused, 17 invalid, 0 broken |
| Each of ten parts of the last round taken out in turn | a test fails every time |
| Leak sweep, Drizzle, with Docker | exit 0: 155 apps, 173,962 requests |
| Leak sweep, MikroORM, with Docker | exit 0: 135 apps, 145,250 requests |
| Compile sweep | 24 passed |
| Behaviour corpus, MikroORM | 2,922 passed, 0 failed, 37 expected failures |
| 991 models in the repository | the last round refuses and gates none of them newly |

Not run locally on this head: the behaviour corpus on Drizzle, and any suite on the merge
with today's main. CI covers both.

## Not covered

- Reactors started by an event: they run as the system principal, not as part of a request.
- Hand-written `extern` code.
- In the property test: brokers, dead letters, tenancy and the frozen backends. MikroORM
  refuses observers, so those are compared on Drizzle only.

## Filed

#9006 and #9007.

## Traps

- Run the full suite in shards: one background job ends after two hours.
- The property test puts 8 groups in one app; one bad group costs the whole app.
- Before trusting a find, check that both requests of the pair name the same row.
- The fast host declines a MikroORM deployable. `test/support/rule-flow/mikro.mjs`
  clears `persistence` for the host's plan only.
- `run-mikroorm.mjs` needs a Postgres database named `app`, or `DATABASE_URL`.
- Rebuild (`npx tsc -b`) before a run that goes through the CLI.
- Revert a mutation with a file copy, never with `git checkout`.
