# Handover: last serious bugs before v1 (29 December, about 00:50 UTC)

Coordinator above: session_01EvP37HAbdKrW2bDePDi5Tt. Nothing here is uncommitted.

## In work

- #8998 (min/max over an id or bool column): worker session_01EvP37Fz3bzsk9jabiKVMjY, branch `claude/8998-minmax-id-bool`, on top of `claude/8967-datetime-minmax`. It was told to report to the coordinator. Archive it after checking the branch is on origin.

## With TRAIN-13 (session_01EvP37K3NyHfZ9sB6oJ4JUb)

| Branch (`claude/…`) | Head | Issue |
|---|---|---|
| 8981-declared-rename | 0576b3c0a3 | #8981 |
| 8967-datetime-minmax | a0ecab3238 | #8967 |
| 8713-criterion-names | 26a15ea1c6 | #8713 |
| 8977-diff-chain-wire | c59bede8dd | #8977 |
| 8985-service-ref-gate | 75a4608e43 | #8985 (conflicts with main 557d9128e8) |
| 8993-mikroorm-column-name | 9f75e9d2d7 | #8993 (conflicts) |
| 8929-consumer-db-away | f4b57e1674 | #8929 |
| 9003-named-call-args | 06ebe2c2e5 | #9003 |
| 8990-upload-cleanup-race | 150e7aac8b | #8990 |
| nightly-ui-suites-login | cc67f71d48 | #4498 |
| nightly-conformance-gate | a215b1b812 | #9009 |
| nightly-schemathesis-w8 | 293bd5756d | #4498 |
| nightly-not-reached | c36acad299 | #8984, #8988 |
| nightly-sast-triage | 8f93ed8575 | #4498 |

None has run in CI. Several never had one full `npm test` run. After the train lands, check that each issue closed (they are assigned and `in-progress`).

## The 24 older branches from the landing list (#6842)

Method: added lines of each branch compared with main, the state of its issues, and spot checks in the code. No repro was run again, and the clone is shallow. Nothing was deleted.

**On main** (nothing to land): leak1-upload-limit-ui (train 12), bug10-inherit, bug15-group5, 7189-7191-leftovers, 8341-file-facts-from-store (`admitFiles` is on main), aggregate-no-json (`toJSON` refusal is on main), bugx-group5.

**On main as far as checked** (issues closed, code since moved or rewritten): bug15-group1, bug15-group4, bug14-group1, 7000-counted, 7000-on-main, 8065-generated-names, 8050-8061-node, 7794-embedded-values, 7834-7835-silent-loss, bug11-5208 (the versioned delete is on main), 7210-scaffold-money (the least checked: most of its `_body-builders.ts` lines differ).

**Dead:** hard1-destroy-gate (#8487 was a duplicate of #8338), bug11-group4 and bug11-group5 (their author released them for other branches), 7878-step10-bridge and 7878-gates-builder-2 (steps of the rework #7878, rewritten since; not verified line by line), bug13-wip-4355 (unverified WIP; #4355 is open and `frozen-target`).

**Still worth landing:** none found.

## Open, not started

- #9002 the service-principal gate check skips a `send` into another context (read in code).
- #9004 `sort: [error]` on `DeadLetter.all(<criterion>, …)` refused as "never read" (not investigated).
- #9010 upload cleanup: a copy chain between two saves may keep a deleted file (read in code).
- #8979 one version conflict parks a whole timer batch. Judged not serious: nothing is lost, it needs a design choice.
- #8975, #8555, #8529, #8836, #8644: not looked at.
- #8879, #8842, #8762: still open although their trains landed; check and close.
- `claude/leak1-sast-node-projections` (25343ade44) is on neither main nor a train; check whether it is still needed.
- With the schema change (#8825), not mine: #8878, #8919, #8300, #8968, #8969.

## Nightlies and frozen targets

The "generated Playwright UI suites" job stays red after train 13: the four frozen stacks still fail (causes on #8868). #8991 needed no change (frozen only, already recorded as expected failures).
