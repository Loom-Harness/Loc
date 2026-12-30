# Handover: warnings and bug train 23

From session_01EvP37F75F6VjPCPeYapMUa to its successor. Coordinator: session_01EvP37GbLt36TtnaHzFN8sq.
This branch holds notes only. Delete it when done; never merge it.

## State

| Part | Branch | PR | State |
|---|---|---|---|
| Warnings, #9051 #9052 | claude/9051-warnings | #9130 | open, auto-merge on, last push fixes the red shard 7 |
| 2a, #9109 #9113 #9116 | claude/bug-train-23 | #9133 | open, auto-merge on |
| 2b, #9117 | claude/9117-timer-shared-event | #9132 | open, NOT armed |
| 2c, #9112 | claude/9112-file-address | none yet | pushed, one commit on #9107's head ada22a70e |

2a and 2b already had PRs when the request to push without PRs was read. No session watches the PRs now.

## Coordinator's rules
- 2a needs no review.
- 2b: attack review before arming. Its docs must say what a listener may carry from tenant rows into a shared event (done, docs/tenancy.md).
- 2c: attack review before arming. The PR body must say why there is no simpler way than a second lookup at download. The simpler way covers all four cases, so there is no second lookup.
- Send the coordinator 2b and 2c when they are up. 2b's link has not been sent yet.
- Security findings go to the coordinator by message only: the repository is public.

## Left to do
1. #9130: CI on the last push. It takes the unused enum values out of the example models (examples-zero-warnings.test.ts demands none).
   Four suites passed on it (zero-warnings, readme-quickstart, order-explicit-equivalence, acme-explicit-architecture). The other suites
   that read the examples did not finish locally: expect a snapshot or the .NET acme baseline to need a refresh.
   The PR body still says the examples keep their leftover values and that json-report.test.ts names a warning. Both are no longer true.
2. 2c: 177 suites ran on it, frozen locks and censuses included: 3594 pass, 10 fail, all in
   test/generator/typescript/file-access-store.test.ts with "savedAddress is not a function". Its stub of
   `../platform/file-address` (line ~151) needs `savedAddress` beside `fileAddress`. Then, when #9107 is on main, move
   the commit onto main and open the PR as ready. Body: HANDOVER-PR2C-BODY.md. Do not arm.
3. 2b: its red shard was the wire golden of timer-each-tenant. It is re-recorded and pushed.

## Proven
- Warnings: mutations of the conditions fail their fixtures. Over 1001 models: 27 warnings before the examples were fixed.
- #9116: new case in test/e2e/runtime-role.test.ts passes on Postgres 16, and fails on main with 42501. Drizzle output byte-identical on the models compared.
- #9117: timer-each-tenant.ddd `test e2e` passes; main refuses the model.
- #9112: test/behavioral/file-link.mjs 189/189. On #9107 without the change, 19 of the then 186 fail. Three mutations each fail the matching checks.
- The frozen locks passed on a tree with 2a, 2b and an earlier 2c that had the second lookup (dropped).

## Known gap in 2c
A row of a policy-shared aggregate read with `ignoring tenantOwned` still names the reader's tenant.

## Filed
#9128: `npm run db:seed` signs in as the runtime role.
