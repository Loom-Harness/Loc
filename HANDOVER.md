# Handover: operations declared on an entity part (#5179)

Branch `claude/5179-part-operations` at 0bff7bec4. Draft PR #9045 into `main`, not armed. #9036, its base, has landed.
The coordinator says when to mark #9045 ready (CI slot), after REVIEW-PARTS (session_01EvP37KA7fAdspY7w5onzNB) has
looked at the review fixes. Merge `main` only on a conflict; one push per batch; no force-push. Rules: newest
"How branches land" comment on #6842.

## What is built

- `operation` inside `entity X`, called by the aggregate's own bodies only: `l.change(q)`, `bill.move(to)`. No route.
  IR `EntityPartIR.operations`, call kind `part-operation` (`on`, `part`, `called`). Node + React; frozen targets refuse.
- Node: methods keyed by unexported symbols, `l[change$](q)`; `l[change$called](q, currentUser)` when the gate is judged there.
- Gates placed by `src/ir/enrich/called-gates.ts`; masks followed through part calls (`mask-flow.ts`, `mask-refusals.ts`).
- `covers` / `entitles` name a part operation by its path. `ddd conform` and the leak sweep know who may change each
  field of a part (`fieldWays`, `src/conformance/sweep-facts.ts`).
- Fixtures: `part-operations`, `part-write-order`, `part-write-gates` (corpus). Property tests: `scripts/rule-flow.mjs --calls`.
- Review fixes (last batch): order of evaluation, null tests, two type errors of generated code, chapter 06.

## Decisions, with the reason

- A gate leads the caller's own only where the call always happens and nothing it reads has changed; else it is judged
  at the call. A gate that reads a part a `get` may not find is judged at the call: the 404 comes first.
- The value of a write, and the arguments of a part call, are evaluated before the part is looked up, when they run an
  operation: JavaScript resolves the receiver first, and the write would go to a part nobody holds.
  `written` in `render-stmt.ts`, `CALL_PART` (`callPart$late`) in `render-expr.ts`.
- A path behind a checked reference is rendered `(heldPart(…), l.box)`: `heldPart(…).box` loses the null test for tsc.
- A null test of a part's field ends at a call that may change that part. State goes by type (`holdersOf` in
  `typing/elaborate.ts`): a reference, a loop variable, a parameter, a parenthesised let. An operation of a part ends only
  tests on that part and the ones inside it (`reaches`, by operation name, so two parts with one name both count).
- The stricter rule stays for `if l.note != null { prune()  return l.note }`; the message says to write `let note = l.note`.
- `exists` in a part operation's `requires` / `when` is refused where it is declared. No `emit` in a part operation.
- Whether an entity is a part is asked by `"parentName" in e`, never by `"operations" in e`: parts have both kinds of members.
- Part operations count as traceability targets: they are named declarations of the model.

## How to run each check

From the repo root after `npm install`, `(cd test/behavioral && npm ci)`, `npx tsc -b`. MikroORM needs
`DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres` (start the local PostgreSQL 16, set that password).
Broker and mail fixtures need `dockerd --registry-mirror=https://mirror.gcr.io`.

| Check | Command |
|---|---|
| Fixtures | `cd test/behavioral && node run.mjs <names>` / `node run-mikroorm.mjs <names>`; goldens: `LOOM_WIRE_UPDATE=1` |
| Type-check of generated code | `LOOM_TS_BUILD=1 npx vitest run test/e2e/corpus-tsc-build.test.ts`; one: `LOOM_CORPUS_TSC_CASE=<name>` |
| Property tests | `node scripts/rule-flow.mjs [--calls] [--mikroorm] --count 300 --seed N --jobs 3` |
| Leak sweep | `npm run test:leaks`, `npm run test:leaks-mikroorm`; planted faults: `node run-leaks.mjs --planted` |
| Conformance corpus | `npm run test:conform-corpus` (about 40 min) |
| Null tests, calls | `npx vitest run test/language/validation/{statement-narrowing,part-operations}.test.ts test/ir/part-operations.test.ts` |

## Proven

On the review fixes: type-check 474 of 476 (two did not install: npm has no `@aws-sdk/core@^3.982.4`; the coordinator has it);
property tests 300 Drizzle, 120 MikroORM, 78 whole requests, 0 broken; 20 planted faults caught; 15 part and call fixtures on
Drizzle; `part-write-order` and `part-operations` on MikroORM; frozen output lock; 7 mutations caught.
Before them: full leak sweep and full corpus on both adapters, 22 unit and 3 property mutations.

## Not proven

- The full MikroORM corpus on 0bff7bec4 (CI does not run it on the PR). Started and stopped; no result.
- The full leak sweep and the full Drizzle corpus since the review fixes.
- Compile sweep, most of `test/generator`, `test/conformance` and the remaining unit suites: never run on this work; CI has them.

## To add

`service-principal-gates`: `gate write Booking POST /api/book/cancel` is public through a service principal by design. Add its
row beside `/api/book/confirm` in `known-leaks.json`. The conformance corpus reports it; the full leak sweep of 29 December
did not, and that sweep fails on a row it does not see, so run both after adding it.
`dead-letter-error` (`GET /api/parked-order?type=probe`, 500) is documented behaviour of `first` on an empty list, not a bug.

## Traps

- The behavioral runs do not type-check generated code. Run the type-check for every emitter change.
- `bin/cli.js` runs `out/`: `npx tsc -b` before any CLI, fixture or mutation run.
- Vitest prints `FAIL` lines to stderr: a mutation script that reads stdout alone reports everything as missed.
- An edit of a frozen emitter needs `node scripts/frozen-emitters.mjs --declare <kind> "<why>"`, also when output is identical.
- Two suites at once run out of memory (4 cores, 15 GB). Run long checks from a copy of the tree, with `git init` in it.
