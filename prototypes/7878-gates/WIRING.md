# Step 9 wiring plan, per builder file

Line numbers: `main` b0076219 and later may shift them; the function names are what counts.

## Where it stands

**W4 is with the train** (`claude/7878-w4-gated-bodies` @ 07f996a996). Generated bodies
hold a repository as `Handed<Agg>Repository`, which answers read-only rows and stores only
what a gated function returned. The class still takes and answers the instance, for the
code W7 and W6 convert. Left over from W4: `insert`/`save` below, #8615 (due before W8)
and #8627 (due with W6).
Three interim forms remain, and each has the slice that closes it:

| Interim | Why it is there | Closed by |
|---|---|---|
| `save(row: Order \| ChangedOrder)` takes the class instance | bodies still save the row they called an operation on | W4 converts the bodies, W6 drops the class from the type |
| `StoredOrder` is the instance and the read-only row at once | bodies still call `order.ship(…)` | W4 converts the bodies, W6 narrows loads to `LoadedOrder` |
| A gate's `exists` opens the asked repository with a cast handle: `new SealRepository(db as never, events)` | a repository still takes `db`, not `work` | step 10's repository conversion: the gate passes `work`, and `existsHandle: "db as never"` goes from `gates-builder.ts` |

`insert` still calls `save`. In W4 `insert` only inserts and `save` only updates, where
zero rows is the 404 or 409. ARCHB6's marker for #8426 (`storedRow`/`isStored`) and its
`rowSaved` line then go, and `save-after-delete.mjs` must stay green.
This is ARCHB9's to do, agreed with ARCHB6. What to watch:

- **A body that creates a row and saves it twice.** The second write is an update, but an
  act on a new row answers a new row (`Acted`), whose type only `insert` takes. So
  `insert` must answer the row as a loaded one, and the body goes on with that.
- Every save form reads the marker: the relational, embedded, document and guarded
  builders, on both adapters. Its row in the restricted-imports table goes too.
- Seeds and hand-written handlers may save a new row without a create. Check both.

## The idea that keeps every PR small

One function, `honoWorkflowStmtTarget` (`workflow-builder.ts`), already renders the
gates, creates, operation calls, saves and deletes of **command dispatch, routed
handlers, workflows and reactors**. Converting it converts most call sites at once.

Workflow and reactor bodies change no aggregate themselves (#8167): they send a
command, and its handler runs the gate under the sender's principal. So "a reaction's
create skips its gate" has no case left; W4 drops it from the plan and the builder.

## The rule for a gate that reads

A gated function takes the entry's `work` (`kit/node/platform/work.ts`, step 10) and
runs its own query through it: `own(work).run((db) => …)`, on the context's own database
where the app has several. So it reads in the transaction of the body that called it. A
gate that read through a module-level `db` inside its caller's own `tx` hung on a pool
of one connection (#8111). The corpus fixture `exists-gate-in-transaction` stays green
in every PR. Entries that step 10 has not converted yet pass the bridge
`ambientWork(db, events)`, which ARCHB10 deletes at the end.

## One shape for every function

`await orders.save(await shipOrder(work, order, "DHL"))`. An act returns the row
`save` takes (`ChangedOrder`); a `LoadedOrder` is not saved as it is, so a forgotten
`await` does not compile. On a second act on the same row it does, and `save` refuses
the row when it runs. An act that answers returns `{ row, result }`. No generated body
of the corpus saves a row no operation ran on; W4 keeps each save beside its act.

The arguments are the same for every act: the work, then the row, always awaited,
whether or not the gate needs them today. A gate the model gains later changes no call.
An act that reads no user takes the work of any caller, nobody included, so `ctx.work`
is on every hand-written handler, also without sign-in. A handler holds the narrow
`HandedWork`: it can pass it on, and cannot open a transaction or change the caller.

## Converting in steps

To convert in steps, a repository first returns a row that is **both** things:
`Order & LoadedOrder`. Old call sites still find `order.ship(…)`; new ones may pass
it to `shipOrder(work, order, …)`. The last PR narrows it to `LoadedOrder`, and from then on a
missed call site does not compile.

## The slices

Released by the owner on 23 December (#7878), in parallel with steps 5 to 7. Each is
a branch head without a PR: ARCHLEAD clears it, TR5 puts it in a train. Behaviour
stays the same unless the row says otherwise.

| # | What | Files | After |
|---|---|---|---|
| W1a | Ship `row.ts`, `gate.ts` and every `<agg>.gates.ts`; nothing calls them | `emit.ts`, `layout.ts`, `gates-builder.ts` | the rename train, #8154, W2 |
| W1b | Drizzle repositories return the double type and gain `insert` and `remove`; `save` calls `assertSettled` first, before step 2's `admitFiles`. A repository of an aggregate that holds a `File` remembers the file keys, per field, when it loads a row, and `save` compares with those instead of reading the row again: an operation changes the row in place, so the row itself no longer has them | the Drizzle `repository-*` builders, `aggregate-wire.ts` | W1a, steps 2 and 8, #8130, #8131, #8132 |
| W1c | The same for MikroORM | `emit/mikroorm-*`, `in-memory-run.ts`. The base readers need no change: they build rows through the shared hydrate | W1b, #8131 |
| W1d | The gated functions take `work` in place of `(caller, db)`; ships `work.ts` | `gates-builder.ts` | W1c, step 10's first head |
| W2 | One restricted-imports module | done, waits for a train | #8154 |
| W3 | Dropped. ARCHB10's generated `platform/auth/callers.ts` makes the caller and its tenant; W4 uses `work.caller` | | |
| W4 | W4a and W4b as one change: a body's create, call and delete go through the gated functions, and each save sits beside its act | `body-acts.ts` (new), `workflow/statements.ts`, `workflow/counted.ts`, `workflow/route.ts`, `explicit-handlers/dispatch.ts`, `gates-builder.ts` | W1b, W1c, W1d, the file splits, ARCHB10's repositories, ARCHB6's store wiring |
| W5 | Empty: no derived route writes a row any more (ARCHB4, #7878 comment 8049084647) | | |
| W7 | Seeds and the `SystemScope` rule (ARCHA2); observers and generated tests (ARCHB4). The gated create of an event-sourced aggregate is new behaviour: its own fixture and head | `emit/seed.ts`, `emit/integration-tests.ts`, `emit/aggregate.ts`, `read-record.ts` | W4 |
| W6 | Hand-written handlers get `work` and the read-only row. **Breaks them once** (owner, decision 5), A1's result half lands before it; fixes #8101. Takes the narrowing with it: `save` takes only `ChangedOrder`, reads answer `LoadedOrder`, `delete` goes; and the import check of hand-written files (#8523) | `hatch-wrapper.ts`, the stub, `docs/extern.md`, the repositories, `src/cli` | W7, A1 |
| W7b | A body moves out of its entry's file and receives `work` | the workflow and handler builders | with step 6 and ARCHB6 |
| W8 | Close it: the class and the caller makers join the restricted table, no generated body casts a row, the censuses this makes needless retire. Proof: undo each conversion in turn, and `tsc` or the generator must refuse it | the W2 table | all of the above on `main` |

Every slice carries: wire goldens unchanged on both adapters, `exists-gate-in-transaction`
green, `npm run test:leaks` with no new finding, the corpus `tsc` leg, and its numbers on #7878.

**Whom a gate judges.** A caller that has a user. A reaction has one, the system principal,
so it is judged like any other (D-REACTOR-SYSTEM-PRINCIPAL). A `SystemScope` (a seed, an
observer) has only a reason and is not judged. W7 adds that arm, in one helper for
create, operation and destroy.

A gate's `exists` reads through a find of the asked aggregate's own repository. So it
sees the rows the caller may read, and with `for write` only those the caller may also
write (`src/ir/enrich/exists-reads.ts`).

### What W4 must show

1. The authorization census (`gateSites` in `test/ir/authz-emitted-census.ts`) counts a
   **call** to a gated function as the applied gate, not the gate's text in the gates
   module. Until W4 it skips those modules, because text nothing calls protects nothing.
   Its proof: remove one call from a generated body, and the census goes red. The same
   for the tests that read `calledText` (`test/_helpers/called-files.ts`), which then goes.
2. Every save stays beside its act, so `save` receives what the act returned.
3. A gate that queries runs in an app with several databases (`.on(<database>)`): nothing
   calls the functions before W4, so nothing has run that path yet.
4. REC1's decision record D-GATED-WRITES (77804c66ca) lands here, every snippet checked
   against emitted code; its paragraphs on hand-written handlers land with W6.

### W6: decided on #7878 (comment 8042589297)

**Release condition (owner, 24 December): W6 is on `main` before the next release is cut.**
A1's result half lands on the next architecture train, and no release may come between the
two. W4, W5 and W7 come before W6, so the release waits for them as well.

- W6 comes after W7 and takes over W8's narrowing of the repositories (`save` takes only
  `ChangedOrder`, reads answer `LoadedOrder`, `delete` goes). Otherwise hand-written files
  break at W6 and again at W8.
- `generate system` judges hand-written files with the restricted-imports table and refuses
  (#8523); no lint rule in the generated project. It refuses a cast to a marked row type by
  name too. The owner confirms the sentence in D-NO-READ-BACK when W6 is scheduled.
- W8 is then only the close: deletions, and the censuses that retire.

### What W6 leaves alone

A1's head lands first and settles what a hand-written handler answers (`hatchResultTs`,
`src/platform/hono/shared/hatch-result.ts`): a row is `ReadOnly<Agg>`, a union arm is
`{ type: "Employee"; value: ReadOnlyEmployee }`. W6 changes only the rows a body holds and
`ctx` (`callLines` and the ctx part of `renderHatchContract` in `hatch-wrapper.ts`).

### From ARCHB0's review (#7878, comment 8003567552)

- Request keys, timers, inbox, folded projections, memberships, registry and partners
  hold platform rows no `requires` covers: they need no gates and no marks.
- A gate that asks `exists` opens a store with the handle; the gates modules never
  unwrap it, and stay off the list of files that may.
- W8's "no casts" covers opening a repository too. The files store opens each holder's
  repository with `as never`; that is the one named exception until step 10.
- W8's rule on who may make a caller lists the wiring files that make a system or
  tenant caller: `host/app.ts`, `host/boot.ts`, `host/idempotency.ts`,
  `host/projections.ts` (until step 6) and `platform/inbox-purge.ts`.
- **Limit until step 10:** a write is gated by an explicit caller, while the read before
  it is scoped by the ambient `requireCurrentUser()`. Nothing checks they are the same.

## Settled with ARCHB0 (23 December)

1. W1 leaves the repository constructor alone. Step 10 adds the scope; few places open a repository.
2. The caller value is step 10's (`platform/auth/callers.ts`); W3, which was to make it, is dropped.
3. Splitting a body from its entry comes before W8 (W7b), so that W8 claims nothing that is not true yet.
4. The merged values of a patch are rendered by one helper, for the gate and for the domain method.
