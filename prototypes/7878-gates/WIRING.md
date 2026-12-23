# Step 9 wiring plan, per builder file

Line numbers: `main` b0076219 and later may shift them; the function names are what counts.

## The idea that keeps every PR small

One function, `honoWorkflowStmtTarget` (`workflow-builder.ts`), already renders the
gates, creates, operation calls, saves and deletes of **command dispatch, routed
handlers, workflows and reactors**. Converting it converts most call sites at once.

Workflow and reactor bodies change no aggregate themselves (#8167): they send a
command, and its handler runs the gate under the sender's principal. So "a reaction's
create skips its gate" has no case left; W4 drops it from the plan and the builder.

## The rule for a gate that reads

A gate's read takes the handle the calling body's repositories are built over. Every
gated function takes `db` from its caller, never a module-level one: a gate that read
through `db` inside its caller's own `tx` hung on a pool of one connection (#8111).
`honoWorkflowStmtTarget` takes that handle as a required argument, and W4 passes the
same one on. The corpus fixture `exists-gate-in-transaction` stays green in every PR.
(Both come with BUGX's fix for #8111.)

## One shape for every function

`await orders.save(await shipOrder(caller, db, order, "DHL"))`. An act returns the row
`save` takes (`ChangedOrder`); a `LoadedOrder` is not saved as it is, so a forgotten
`await` does not compile. On a second act on the same row it does, and `save` refuses
the row when it runs. An act that answers returns `{ row, result }`. No generated body
of the corpus saves a row no operation ran on; W4 keeps each save beside its act.

The arguments are the same for every act: the caller, then the handle, then the row,
always awaited, whether or not the gate needs them today (ARCHLEAD's ruling on the
hand-written handler contract). A gate the model gains later changes no call. An act
that reads no user takes any caller, nobody included, so `ctx.caller` and `ctx.db` are
on every hand-written handler, also without sign-in.

## Converting in steps

To convert in steps, a repository first returns a row that is **both** things:
`Order & LoadedOrder`. Old call sites still find `order.ship(…)`; new ones may pass
it to `shipOrder(caller, db, order, …)`. The last PR narrows it to `LoadedOrder`, and from then on a
missed call site does not compile.

## The slices

Released by the owner on 23 December (#7878), in parallel with steps 5 to 7. Each is
a branch head without a PR: ARCHLEAD clears it, TR5 puts it in a train. Behaviour
stays the same unless the row says otherwise.

| # | What | Files | After |
|---|---|---|---|
| W1a | Ship `row.ts`, `gate.ts` and every `<agg>.gates.ts`; nothing calls them | `emit.ts`, `layout.ts`, `gates-builder.ts` | the rename train, #8154, W2 |
| W1b | Drizzle repositories return the double type and gain `insert` and `remove`; `save` calls `assertSettled` first, before step 2's `assertAttachable`. A repository of an aggregate that holds a `File` remembers the file keys, per field, when it loads a row, and `save` compares with those instead of reading the row again: an operation changes the row in place, so the row itself no longer has them | the Drizzle `repository-*` builders, `aggregate-wire.ts` | W1a, steps 2 and 8, #8130, #8131, #8132 |
| W1c | The same for MikroORM | `emit/mikroorm-*`, `base-reader-builder.ts` | W1b, #8131, A1's change to `base-reader-builder.ts` |
| W2 | One restricted-imports module | done, waits for a train | #8154 |
| W3 | One function that spells the caller: `callerScope`, `entryCaller` in `caller-scope.ts`. Which tenant is in use moves into the tenancy plan as step 5's first commit | done, waits for a train | #8179 |
| W4a | The statement target: gates, `factory-let`, `op-call`, `repo-delete`, `saveBefore`; `ownCopies` uses `isOrder`. **Fixes #8109** | `workflow-builder.ts` | W1b, W1c, W3, the #8111 fix, step 4, and the lanes before it on these files |
| W4b | The save lines of the four handler and route emitters | `workflow-builder.ts`, `explicit-handlers-builder.ts` | W4a. The audit row a handler inserts after `save` belongs to step 4; converting before it would do those lines twice |
| W5 | Derived routes, if any are left | `routes-builder.ts` | W4, the dead-routes removal |
| W6 | Hand-written handlers get `caller` and the read-only row. **Breaks them once** (owner, decision 5), in one train with change A's exits; fixes #8101 | `hatch-wrapper.ts`, the stub, `docs/extern.md` | W4, A1 |
| W7 | Seeds, observers, generated tests. The gated create of an event-sourced aggregate is new behaviour: its own fixture and head | `emit/seed.ts`, `emit/integration-tests.ts`, `emit/aggregate.ts` | W4, #7822 |
| W7b | A body moves out of its entry's file and receives `caller` | the workflow and handler builders | with step 6 and ARCHB6 |
| W8 | Close it: `LoadedOrder` only, `delete` and the unmarked `save` go, the class and the caller makers join the restricted table, no generated body casts a row, the CLI checks hand-written files. Proof: undo each conversion in turn, and `tsc` or the generator must refuse it | repositories, the W2 table, `src/cli` | all of the above on `main` |

Every slice carries: wire goldens unchanged on both adapters, `exists-gate-in-transaction`
green, `npm run test:leaks` with no new finding, the corpus `tsc` leg, and its numbers on #7878.

### What W4 must show

1. The authorization census (`gateSites` in `test/ir/authz-emitted-census.ts`) counts a
   **call** to a gated function as the applied gate, not the gate's text in the gates
   module. Until W4 it skips those modules, because text nothing calls protects nothing.
   Its proof: remove one call from a generated body, and the census goes red. The same
   for the tests that read `calledText` (`test/_helpers/called-files.ts`), which then goes.
2. Every save stays beside its act, so `save` receives what the act returned.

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
2. ARCHB9 takes the caller value (W3); step 10 uses it.
3. Splitting a body from its entry comes before W8 (W7b), so that W8 claims nothing that is not true yet.
4. The merged values of a patch are rendered by one helper, for the gate and for the domain method.
