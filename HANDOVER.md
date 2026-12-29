# Handover: field rules in every kind of body

Branch `claude/field-rules-everywhere`, head `d26153b137`. It is built on train U
(`d55a855547`), which is on main; it merges into main `62e2a2f676` without a conflict.
No pull request: a train takes the branch.

## What changed

- `src/ir/enrich/mask-flow.ts`, `src/ir/plan/mask-refusals.ts`, `src/ir/plan/mask-stores.ts`:
  every callable has one summary, `create` bodies, domain services, observers and value
  objects included. A value object read whole reads each of its fields.
- "One call" means one request: a handler or workflow that chains operations is followed
  like one body, and its gate stands ahead of the first write.
- `test/support/rule-flow/`: the property test writes the remaining kinds of bodies and
  compares lists, paging, headers, the live event stream and audit reads. It boots
  Drizzle and MikroORM.
- A `secret` may decide whether a request is refused, as `docs/auth.md` says; the test
  counts such a trial as `decided`.

## Proof

| Check | Result |
|---|---|
| Full unit suite, 12 shards, on `ad3de3e55c` | 62,344 passed, 6 failed (below) |
| The files of those 6, with main merged in | all pass |
| Property test in the suite (`rule-flow.test.ts`) | 4 passed |
| Bodies, seed 11, count 3000 | 1636 run, 1341 refused, 23 invalid, 0 broken |
| Requests on Drizzle, seed 21, count 3000 | 1092 run, 1908 refused, 0 broken |
| Requests on MikroORM, seed 31, count 1500 | 594 run, 906 refused, 0 broken |
| Each fix taken out in turn | found every time |
| Leak sweep, Drizzle | 152 apps, 168,696 requests, nothing new |
| Leak sweep, MikroORM | 132 apps, 139,984 requests, nothing new |
| Compile sweep | 24 passed |
| Behaviour corpus, Drizzle | 4,590 passed, 0 failed, wire equal to golden |
| Behaviour corpus, MikroORM, with main merged in | 2,899 passed, 0 failed, 37 expected failures |
| Models in the repository | none newly refused, none newly gated |

- The 6 failures were the same on train U's own head. Main has since fixed them
  (`node-mikroorm`, `typing-differential`, `planted-leaks-apply`).
- The full unit suite was not run again after the last commit, which changes only
  `test/support/rule-flow/`, nor on the merge with main, which adds three test-side files.
- Both leak sweeps end with exit 1, for two reasons that are not this branch's:
  - not-reached lists that no longer match: `change-audited.txt`, `principal-copy.txt`
    and `row-read-twice.txt` on Drizzle, `row-read-twice.txt` on MikroORM. The apps
    generated for these models are the same bytes on train U;
  - two models need Docker. Run with Docker, both are fine on both adapters.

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
- The fast host declines a MikroORM deployable. `test/support/rule-flow/mikro.mjs`
  clears `persistence` for the host's plan only.
- `run-mikroorm.mjs` needs a Postgres database named `app`, or `DATABASE_URL`.
- Rebuild (`npx tsc -b`) before a run that goes through the CLI.
- Revert a mutation with a file copy, never with `git checkout`.
