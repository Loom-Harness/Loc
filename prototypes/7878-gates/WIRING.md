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
| W3 | The caller value: each entry makes it once, from `entryScopeKind`, with the real tenant | `principalBinding`, `emitWorkflowRoute`, `emitHandlerFn`, `emitEventSourcedHandlerFn` (`workflow-builder`); `CURRENT_USER_BIND`, `dispatchFunction` (`explicit-handlers-builder`) | same behaviour | goldens |
| W4 | Gates, operations, creates and deletes go through the functions | `honoWorkflowStmtTarget`: `requires` of a call, `factory-let`, `op-call`, `repo-delete`, `saveBefore`; then the save lines in `emitWorkflowRoute`, `emitHandlerFn`, `emitRouteHandlerBody`, `entryHandlerBody`; `ownCopies` uses `isOrder` | same behaviour; **fixes #8111 and #8109** | goldens, `npm run test:leaks`, the verb × caller fixture table |
| W5 | Derived routes | `buildRoutesFile` (create, operation, destroy), `requiresGateLines`, `lifecycleGateLine`, `checkedSaveLine`; `emitCanOpRoute` keeps its own predicate | same behaviour | goldens |
| W6 | Hand-written handlers get `caller` and the read-only row | `hatch-wrapper.ts`, the stub, `docs/extern.md` | **breaks hand-written handlers once** (owner, decision 5); fixes #8101 | a fixture that skips the gate must not compile |
| W7 | Seeds, observers, tests | `emit/seed.ts`, `emit/integration-tests.ts`, `emit/aggregate.ts` (observer rows, the create gate of an event-sourced aggregate) | gated event-sourced create becomes possible | a new corpus fixture |
| W8 | Close it: repositories return `LoadedOrder` only, `delete` and the unmarked `save` go, the class and the caller makers join the restricted table; the CLI checks hand-written files | repositories, the W2 table, `src/cli` | types only | undo each conversion in turn: `tsc` or the generator must refuse it |

W2 can go first. W1 and W3 are independent. W4 needs both. W5, W6 and W7 need W4's shape but not each other.

## What waits for whom (open PRs touching the file, 23 December)

| File | Open PRs |
|---|---|
| `workflow-builder.ts` | #8153 #8147 #8132 #8131 #8130 #8058 #8041 #8001 #7991 #7858 |
| `explicit-handlers-builder.ts` | #8132 #8131 #8130 #8058 #8001 #7997 #7858 |
| `routes-builder.ts` | #8153 #8041 #7997 #7970 |
| `hatch-wrapper.ts` | #8001 #7997 |
| `emit/aggregate.ts` | #8001 #7997 #7822 |
| Drizzle repositories | #8153 #8132 #8131 #8041 #7997 #7787 |
| MikroORM repositories | #8153 #8132 #8131 #8130 #8041 #7997 |
| `base-reader-builder.ts` | #8132 #8131 #7997 #7822 |
| `emit/seed.ts` | #8132 #8131 #7822 |

`ts-output.ts` and `store-imports.ts` were not part of this check.

## Open points for ARCHB0

1. Step 10 opens aggregate repositories with a scope. Should W1 already change their constructor, so that they change once?
2. W3 and step 10 both need the entry to make the caller. Who takes it?
3. A body and its entry share one generated file, so W8 cannot stop a body from making a caller. Splitting them is a separate PR; before or after W8?
4. #8001 lets the domain method merge a patch. `updateNote` then merges only to judge the gate, and passes the patch on. Two merges must agree: one shared helper?
