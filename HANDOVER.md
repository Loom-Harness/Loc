# Handover: operations declared on an entity part (#5179)

Branch `claude/5179-part-operations` at 0f8762d74, on top of `claude/called-operation-gates` at 53ece6059.
Built for node + React; no PR is open. The attack review has not been done.

## State

| Item | State |
|---|---|
| Grammar (`PartOperation`), generated files, printer, name lookup, typing | done |
| IR (`EntityPartIR.operations`, call kind `part-operation` with `on`, `part`, `called`) | done |
| Gates (`called-gates.ts`), part writes, lost parts, walked lists, copies, mask flow | done |
| Node: methods keyed by unexported symbols (`l[change$](q)`, `l[change$called](q, currentUser)`) | done |
| Refusals, frozen row `member:operation@entityPart` | done |
| Docs: target-language, chapters 03 and 06, auth | written, docs tests not run |
| Corpus `part-operations` (relational, embedded, document) | passes on Drizzle and on MikroORM |
| Corpus `part-write-gates`, extended | passes on Drizzle; MikroORM not run |
| Sweep plants (two new) | all 19 caught, Drizzle |

## Left to do

1. Merge `claude/called-operation-gates` again (it may still get review fixes).
2. Unit suites in parts: `test/language`, `test/system`, `test/generator`, the rest. Only a part of `test/ir`
   ran (about 560 tests, no failure). Of `test/system`, 23 files ran: four tests failed, are fixed, and pass.
   The frozen-output lock (`frozen-output-lock-0..3`) has NOT run: it is the proof that frozen output is unchanged.
3. Whole corpus on node, both adapters: `cd test/behavioral && node run.mjs`, `node run-mikroorm.mjs` (needs
   `DATABASE_URL`). Compile sweep: `npm run test:tsc-corpus`, `npm run test:compile-sweep`.
   Leak sweep over every model: `npm run test:leaks`, `npm run test:leaks-mikroorm`; `npm run test:conform-corpus`.
4. Show each new check to fail when reverted. None of this has been done yet. The checks: `part-operations.ts`
   (three codes), the callable-site row, `#call` of `loom.nullable-receiver` and `loom.part-write-lost`, the walked
   list, the held call, the mask flow through a call, the gate placement, null narrowing after a call.
5. Corpus manifest tests may ask for `apiCaller.uncalled` entries for `part-operations` (see `part-writes.corpus.json`).
6. The attack review, then the finish message to the coordinator.

## Decisions and finds

- A bare write in a part operation lowers as a write `into` `this`, so every reader of a direct part write covers it.
- A rule key is `C.Order.Line.change.rule.small`: six segments, which `model-text-key.ts` now reads.
- A `let` or loop variable that refers to a part loses its null test after an operation ran
  (`namesPart`, `elaborate.ts`). This also refuses a read after a sibling operation of the aggregate ran, which
  was accepted before.
- Fixed on the way: a required single part (`contains bill: Bill`) was typed `| null` on node, so a body that read
  it did not typecheck.
- Filed: #9021 (`--trace` output does not typecheck after a `precondition` that tests an optional part).
- The attack sweep reports a finding when a public value is copied into a masked field and stays in both. That is
  no leak; the `carry` operation of `part-write-gates` therefore clears the public field last.
- `rateLimited` on a part operation is reported by the callable-site check, not by `loom.rate-limit-placement`.

## Traps

- `node run.mjs` leaves its work in `test/behavioral/.work`; do not edit `src/` while it or a suite runs.
- After a grammar edit: `npm run langium:generate`, then `npx tsc -b`.
- A change to a frozen emitter needs `node scripts/frozen-emitters.mjs --declare`, which replaces the file's
  earlier reason: keep both.
- The fixture `part-operations.ddd` repeats one aggregate for three shapes: change all three.
