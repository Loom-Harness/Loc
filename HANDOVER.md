# LANG1 hand-over (27 December)

Session: https://claude.ai/code/session_01EvP37GYhPHtBjemuizYSg3. All work is pushed.
Rules in force: open no PR, hand green branches to a train, report once and short.

## With a train already (nothing to do unless it comes back)

| Branch | Head | Issues | With |
|---|---|---|---|
| `claude/lang1-builtin-names` | `ef8f80ba0` | Fixes #8729 #8730 #7542 #8833 | on main |
| `claude/lang1-enum-match` (contains `lang1-match-else-names`) | `0db20d4f20` | Part of #5824, #5810, #7038 | FIX3, in `claude/train-v13` |
| `claude/lang1-derived-follow` | `8529caed94` | Fixes #8942 #8616 | FIX2 |
| `claude/lang1-base-parts` | `4f0efc9bee` | Fixes #8966 (no full suite run) | FIX2 |

## Waiting for the common pass (CODEMOD, `claude/8825-codemod`)

| Branch | Head | Issue |
|---|---|---|
| `claude/lang1-resources-clause` | `7477c484ec` | #5811 `dataSources:` is spelled `resources:` |
| `claude/lang1-field-access-front` | `477e941c4f` | #8913 `internal note: string`, word in front |
| `claude/lang1-internal-operation` | `e91c5df8dc` | #3844 `internal operation` / `create` / `destroy` |

- The first two land inside the pass; their own tests are red until it has rewritten the models.
- #3844 contains #8913, so it needs a train of its own right after the pass. Its fixture still
  says `dataSources:`; the pass has to rewrite it, or do it by hand when rebasing.
- Proven: the full fast suite ran on all four language branches together with both rewrites
  applied, on the main of 27 December. All 46 failures were repaired on the branches and rerun,
  but the whole suite was not repeated. The `create`/`destroy` part of #3844 came later and has
  targeted tests and its fixture on the node leg only. ARCHC cleared both parts of #3844
  (pages and frontend contract not tried by them; the branch has a page test).
- After the pass, run once:
  `LOOM_TYPING_DIFF_REKEY=origin/main npx vitest run test/system/typing-differential.test.ts`.
- Owner decision: no upgrade path; the old spellings are plain parse errors.
- When #5811 is on main, tell ARCHB10: #8878 rebases on it. #8903 (internal `dataSource*` names)
  is CODEMOD's and starts after the pass and #3844.

## Not started: #8924 with #8063 and #8976

Claimed on the issues, planned branch `claude/lang1-foreign-home` (does not exist).
Start when `claude/mask-events-train-fixes` and `claude/archc-context-labels` are on main.
ARCHLEAD accepted this design; ARCHC reads the result; due about 14 January.

a) A lowered reference to another context's declaration carries that context: id, record, value
   object and enum types, the event of a fold or `on`, the aggregate of an `exists`. Taken from the
   linker. An own or root reference carries nothing, so other models lower exactly as today.
b) One lookup in `src/ir/plan/`: reference plus the context it is written in gives the declaration
   and its home. A type inside a found declaration is looked up from that home. A sent answer is
   looked up from the send's target context, the same rule as ARCHC's `handlerOf`.
c) `siblingValueObjects`, `siblingEnums`, `siblingEvents`, `homesOf` and the search by name in
   `declaringContext` (`src/ir/util/projection-source.ts`) go. A census refuses a new search by name.
d) #8063, second branch: `loom.foreign-name-clash` goes. Where one context holds two of a name, the
   foreign one gets its context in front (`SalesKind`), spelled once in the symbol plan so import
   alias, class and OpenAPI component agree. Models accepted today keep their generated names.
   Frozen targets refuse the new form. `loom.hosted-type-name-collision` stays.
e) Subscriptions are matched by context and event, also at run time.

- a) to c) fix #8976 (`Billing.Order id` references `sales.orders`; model on the issue) and need a
  corpus fixture that boots it on node. ARCHB10 has been told; the reference column and its key come
  from the same lookup, so agree with them before their re-mint.
- Today's gap: two foreign ids of one name in one context are not refused.
- Frozen emitters read the pools (`dotnet/bcl-collision.ts`, `elixir/vanilla/changeset-emit.ts`,
  the walker model): change them mechanically, output byte-identical.

## Traps

- The full suite needs the whole machine: run it in two halves, at most one light vitest beside it.
- A mutation or corpus run through the CLI needs `npx tsc -b` first.
- The push check examines the branch checked out in `/home/user/Loc`, not the one being pushed.
  Check the branch out there first; it takes about nine minutes.
- A corpus fixture newer than the freeze needs `frozenRefused` in its sidecar, a wire golden
  (`cd test/behavioral && LOOM_WIRE_UPDATE=1 node run.mjs <id>`), a caller for every route, and a
  line in the import and probe censuses.
- The rewrite scripts cannot see a test source built from string pieces; it shows up as a parse
  error in its own test. The fixture of `loom.field-access-line` must keep the word on its own line.
- A new row in `docs/target-language.md` needs `LOOM_RULES_UPDATE=1` on `target-language-rules.test.ts`,
  then the `todo` rows filled in.
