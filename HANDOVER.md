# Handover of HOME-6: names shared by two contexts (#8063, #8924 part d)

PR #9064, **draft**, branch `claude/8063-shared-names`, head `8a5d0e7bc`. Fast-forward only.
The coordinator says when to mark it ready; a short second review comes first.
Neutral wording in everything public. Landing rules: the newest rules comment on #6842.

## The review's points

| # | Point | State | Proof |
|---|---|---|---|
| 1 | A check fell silent beside an event of the same name (owner and field were one text, split at a dot) | Fixed as a class: owner and field are two values (`HiddenMember`, `FieldRef`), an unknown event throws (`src/ir/util/events-named.ts`) | `test/system/joined-name-census.test.ts`, `test/ir/mask-stores.test.ts`, firing census beside a namesake context. Mutations "split again" and "no throw" fail |
| 2 | Unquoted event key in the live stream with tenancy | Fixed: `eventAsKey` in `realtime-builder.ts` | `test/generator/unhosted-namesakes.test.ts` (hosted cases parse every file). Mutation "unquoted" fails. Swept: `namesake-event-tenancy` |
| 3 | Two event-sourced workflows folding namesakes lost state | Fixed: one row reader per context (`rowReaders`/`rowReaderOf`, `workflow-eventsourced-builder.ts`) | `shared-names.ddd`, workflows `Collect` and `Close`, both adapters. Mutation "single row reader" fails |
| 4 | Stored rows once the clash goes away | Fixed: `renameStoredSql` gives a row the current name, `parkAmbiguousSql` parks one that may be either; claims and the listener key hold the declared name | `test/behavioral/namesake-rows.mjs`, 11 checks, both adapters, real Postgres. Mutations "spelling" and "key" fail |
| 5 | Heard, unhosted events did not count as taken names | Fixed in `src/ir/plan/shared-names.ts`; the refusal gives the identifier | `test/ir/shared-names.test.ts`. Mutation "heard" fails |
| 6 | A migration step cannot name the second enum | Filed, not fixed: #9039 | - |

The review's method is a test: a small set in the fast tier (`unhosted-namesakes.test.ts`),
the whole one in `scripts/namesake-sweep.mjs`. Also filed: #9040 (a bare aggregate name takes
the first context that declares it; `main` does the same).

## Decisions

- **The listener key and destination hold the declared event name; only the row's `type`
  follows the deployable's names.** So claims and per-key order survive a name change.
- **Each relay pass runs one rename statement in every durable node app.** A clash may have
  ended, and the app without one cannot know. Parking and its log exist only where two are possible.
- **A row that may be either event parks; the operator chooses** (`--as=Sales.Placed`). Guessing
  would deliver it to the wrong listener.
- **An event stream's rows keep the declared name**: a stream belongs to one context.
- **`consumer-inbox.test.ts` asks for one key per handler of one event**, not across two events of
  one declared name: a message id belongs to one event. The reviewer should look at this change.
- **`tenantBoundDestinations` answers only when all events of a shared destination agree.**
- **`joined-name-census` has an allowance for `mask-flow.ts`**, added with the #9036 merge.
- **The throw in `rowReaderOf` is an invariant** in the throw census: `apply(e: Event)` links only
  to an event of its own context (tried on a model: a linking error).
- **`READS_STORED_EVENT` in `mask-point-census` also matches `${rowToEvent}(`**, since the reader
  is now called by name. A seeded reader in `inbox-builder.ts` fails it.

## Merge with #9036

Done in `d866c0612`, conflicts in the four mask files. #9036's flow (partial updates, chains,
called operations) is kept, and its labels are built with `hiddenMember(...)`. Its own tests pass
in the unit run below. GitHub reports the PR as mergeable; `main` has moved since.

## Checks

After the merge:
- Unit suite on `d866c0612`: 51,132 passed, 2 failed (the two censuses above). Fixed in
  `8a5d0e7bc`, which changes test files only. Both files pass; the whole suite was not run again.
- `tsc`, test typecheck, lint and the push hook: clean.
- `run-leaks.mjs`: **stopped unfinished**: 60 apps on drizzle, 77 on MikroORM. Each app's number
  of findings equals its number on the known list. The runner's own verdict, its `not-reached`
  comparison and the planted defects did not run.

Before the merge only (not repeated):
- `shared-names`: node 34 passed, MikroORM 33 passed (4 waived, #6867). `namesake-rows`: both adapters.
- Seven fixtures beside a hosted namesake context match their goldens, except the parked type in
  `listener-cause` (`Sales.Filed`, expected).
- Code against `main`: 1,110 apps, 977 the same, 133 differ by the rename statement alone.
- Namesake sweep over the corpus and examples, and diagnostics over 3,773 models from the tests.
- The nine mutations: resplit, nothrow, spelling, key, heard, heads, unquoted, single reader, root shadow.

## How to run

```bash
npm run build && npx vitest run --project unit --maxWorkers=4   # about 100 min
npx vitest run --project unit test/system/joined-name-census.test.ts test/generator/unhosted-namesakes.test.ts
node scripts/namesake-sweep.mjs                # corpus and examples; --diagnostics <dir> for many
docker run -d --name pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=app -p 5432:5432 postgres:18
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/app
cd test/behavioral
node run.mjs shared-names; node run-mikroorm.mjs shared-names; node namesake-rows.mjs
LOOM_SWEEP_JOBS=2 node run-leaks.mjs           # LOOM_SWEEP_PERSISTENCE=mikroorm for the other
```
The scripts for the mutations and the code comparison were scratch files and are gone.

## Unproven, in order

1. Both `run-leaks.mjs` runs to their end, exit 0.
2. `shared-names` and `namesake-rows` on both adapters after the merge.
3. The code comparison after the merge. The PR body gives the figures from before it.
4. The final `namesake-sweep.mjs` was not run whole; earlier versions of it were.

## The rest of the brief (second branch, not started)

- Registry, membership and partnership looked up by context, with the comparison test.
- Two hosted projections of one name in `src/ir/plan/delivery.ts`.
- `OrgFounded`; `homesOf`.
- #9026: a timer takes the first of two events; two hosted ones are refused today.
