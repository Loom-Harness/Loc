# Step 9 wiring plan, per builder file

Line numbers: `main` b0076219 and later may shift them; the function names are what counts.

## The idea that keeps every PR small

One function, `honoWorkflowStmtTarget` (`workflow-builder.ts`), already renders the
gates, creates, operation calls, saves and deletes of **command dispatch, routed
handlers, workflows and reactors**. Converting it converts most call sites at once.

To convert in steps, a repository first returns a row that is **both** things:
`Order & LoadedOrder`. Old call sites still find `order.ship(…)`; new ones may pass
it to `shipOrder(…)`. The last PR narrows it to `LoadedOrder`, and from then on a
missed call site does not compile.

## The PRs

| # | What | Files | Output | Proof |
|---|---|---|---|---|
| W1 | Emit the gates modules and the kit files `row.ts`, `gate.ts`. Repositories return the double type and gain `insert` and `remove` beside `save` and `delete`; `save` calls `assertSettled` as its first line, before the `assertAttachable` query of step 2 | `emit.ts`; Drizzle: `repository-builder`, `-save-`, `-find-hydrate`, `-document-`, `-embedded-`, `-eventsourced-`, `-port-builder`; MikroORM: `emit/mikroorm-{relational,document,embedded,event-sourced}`; `aggregate-wire.ts`, `base-reader-builder.ts` | larger, same behaviour | wire goldens on both adapters; the real compile leg with npm packages |
| W2 | One restricted-imports module: tables, `sqlOf`, `wire`, `gatedAsync` as rows of one table | `ts-output.ts`, `store-imports.ts` | identical | corpus diff |
| W3 | The caller value: each entry makes it once, from `entryScopeKind`; a reactor gets a `ReactionScope`; the tenant is the one in use (`operatingOrg` when the switch gate exists, else the claim), from one function shared with `openProjectionStore` (#8124) | `principalBinding`, `emitWorkflowRoute`, `emitHandlerFn`, `emitEventSourcedHandlerFn` (`workflow-builder`); `CURRENT_USER_BIND`, `dispatchFunction` (`explicit-handlers-builder`) | same behaviour | goldens |
| W4 | Gates, operations, creates and deletes go through the functions | `honoWorkflowStmtTarget`: `requires` of a call, `factory-let`, `op-call`, `repo-delete`, `saveBefore`; then the save lines in `emitWorkflowRoute`, `emitHandlerFn`, `emitRouteHandlerBody`, `entryHandlerBody`; `ownCopies` uses `isOrder` | same behaviour; **fixes #8111 and #8109** | goldens, `npm run test:leaks`, the verb × caller fixture table |
| W5 | Derived routes | `buildRoutesFile` (create, operation, destroy), `requiresGateLines`, `lifecycleGateLine`, `checkedSaveLine`; `emitCanOpRoute` keeps its own predicate | same behaviour | goldens |
| W6 | Hand-written handlers get `caller` and the read-only row | `hatch-wrapper.ts`, the stub, `docs/extern.md` | **breaks hand-written handlers once** (owner, decision 5); fixes #8101 | a fixture that skips the gate must not compile |
| W7 | Seeds, observers, tests | `emit/seed.ts`, `emit/integration-tests.ts`, `emit/aggregate.ts` (observer rows, the create gate of an event-sourced aggregate) | gated event-sourced create becomes possible | a new corpus fixture |
| W7b | A body moves out of its entry's file and receives `caller` as a parameter | the workflow and handler builders | same behaviour | goldens |
| W8 | Close it: repositories return `LoadedOrder` only, `delete` and the unmarked `save` go, the class and the caller makers join the restricted table; the CLI checks hand-written files; generated bodies may cast no row (`as never`, `as unknown as`, `any`), since a cast hides a missed site from `tsc` | repositories, the W2 table, `src/cli` | types only | undo each conversion in turn, a cast site included: `tsc` or the generator must refuse it |

W2 and W3 can go first and depend on nothing here; steps 5 and 6 need W3, so it should land early. W1 starts from step 2. W4 needs W1 and W3. W5, W6 and W7 need W4's shape but not each other.

## What waits for whom (open PRs touching the file, 23 December)

| File | Open PRs |
|---|---|
| `workflow-builder.ts` | #8153 #8147 #8132 #8131 #8130 #8058 #8041 #8001 #7991 #7858 |
| `explicit-handlers-builder.ts` | #8132 #8131 #8130 #8058 #8001 #7997 #7858 |
| `routes-builder.ts` | #8153 #8041 #7997 #7970 |
| `hatch-wrapper.ts` | #8001 #7997 |
| `emit/aggregate.ts` | #8001 #7997 #7822 |
| Drizzle repositories | step 2 (not pushed yet: all eight variants and `repository-builder.ts`) #8153 #8132 #8131 #8041 #7997 #7787 |
| MikroORM repositories | #8153 #8132 #8131 #8130 #8041 #7997 |
| `base-reader-builder.ts` | #8132 #8131 #7997 #7822 |
| `emit/seed.ts` | #8132 #8131 #7822 |

Files W2 touches: `layout.ts`: #7822 #7959 #7997 #8072 #8124 #8143 #8154; `store-imports.ts`: #8124 #8143; `store-module-imports.test.ts`: #8143 #8154; `ts-output.ts`: #8154; `ts-symbols.ts`: #7620 #7959 #7991 #8058 #8072 #8124 #8131 #8132 #8133 #8143 #8148 #8154.

## Settled with ARCHB0 (23 December)

1. W1 leaves the repository constructor alone. Step 10 adds the scope; few places open a repository.
2. ARCHB9 takes the caller value (W3); step 10 uses it.
3. Splitting a body from its entry comes before W8 (W7b), so that W8 claims nothing that is not true yet.
4. The merged values of a patch are rendered by one helper, for the gate and for the domain method.

**Timing:** the owner's approval has a checkpoint after step 8, before step 9. Which of these may land before it is ARCHLEAD's call. W2 and W3 keep behaviour.
