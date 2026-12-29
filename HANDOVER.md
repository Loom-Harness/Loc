# HOME-5 hand-over (29 December): #8063, two declarations of one name in one deployable

Branch `claude/8063-shared-names` @ `8ab5aa775`. Its base landed with bug train 14, and main @ `18a2b1d85` is merged in
(`exists-reads.ts` is main's version). No PR. The "not done" list of HOME-4 is done up to the wide runs; the
part after the coordinator's message is not started (see "Not started"). HOME-4's description of the design
(`git show origin/claude/handover-home4:HANDOVER.md`) still holds, except for what follows.

## What changed

- **Union tags are declared names.** `variantTag` reads `declaredAs`, now on the enum and value-object TYPES too;
  `unionInstanceName` uses the generated names. The tag rewriting in `renamed-declarations.ts` is gone. Two members of one
  declared name: `loom.union-duplicate-variant#namesake`.
- **Events have one name each before a deployable is chosen.** `withUniqueNames` (enrichment, validation) names two of one
  name `Billing.Placed`; `withDeclaredNames` takes it back. The schema keeps `withUniqueValues` (no events: a stream
  stores the bare name). Without it a projection could not hear both, and masks were looked up by the bare name.
  **The price:** a check that compares a name with a constant, a root name or a contract name must use `declaredName` /
  `declaredEvent`. Six lost their diagnostic and are repaired: partnership link events, contract names, root names, page
  elements, a frozen broker consumer, a timer's namesake. A model with a timer whose event two hosted contexts declare is
  still refused.
- **`ddd diff`** follows components through references: `schema-renamed`, compatible, also for a swap.
- **Stored bare rows:** the relay logs `event_dead_lettered` for a row it parks. HOME-4 said the operator's command listed
  them; it listed only rows with no tenant, and did not exist on MikroORM or without tenancy. It now lists them, names
  the candidates, and `retry <id> --as=<Context>.<Event>` delivers one.
- **A value object in a union** is its stored fields: found through other contexts (#9023), without derived members (#9024),
  and the server typechecks. Both are broken on main.
- **Broker and live stream:** three object keys were written unquoted (`Billing.Placed:`). The new fixtures found it.
- **React:** the scaffolded `match` spells `Sales.Total`. A bare `Price(…)` in a page is refused where the backend hosts two.
- `test/behavioral/ui-stack.mjs` passes an event stream through; it buffered the whole answer before.

## Shown

- `corpus/shared-names`, `corpus/shared-names-broker`: goldens from drizzle, MikroORM matches (known waiver #6867).
- `namesake-rows.mjs` (in `run-mikroorm.mjs`): old rows and old claims on real Postgres, both adapters.
- `shared-names-ui` (in `run-ui.mjs`): forms, page state, `match`, one notice per event, in a browser.
- `test/ir/shared-names`, `test/system/namesake-columns`, `openapi-diff`, and the firing census, which raises 127
  diagnostics a second time beside an unrelated context of namesakes.
- `namesake-gen.mjs` (this branch): each corpus model generated with and without such a context: 260 the same, one
  differs: `vo-root-kernel`, a real refusal.
- Mutations, each undone alone and caught: tag, instance name, duplicate variant, unique events, both diff rules, columns,
  prefixed refusal, frozen refusal, order, parking, settling of rows, the fold's and the workflow's old claim.
- `corpus/shared-names` also holds the wire test the coordinator asked for (a nested value object is found by its context);
  it fails when the plan stops at the outer value object.
- By reading generated code only: a mask on one `Placed` stays with it in the wire, live frame and fold.

## Last run

On the merge `8ab5aa775`: 1,098 cells generate the same as main; lint and the typecheck; 110 targeted tests; the firing
census and frozen lock 1; five corpus fixtures against their goldens; emission-sink 2 and 3, generated-name-uniqueness,
openapi-rules, contract-names-served.

On earlier commits of the branch:
- drizzle corpus at `c56ea39e6` and `c91fc7403`: no case failed. 416 cases errored first,
  because I edited `src/` during the run and the CLI refused the stale build; they were run again.
- MikroORM corpus at `cebeed739`: 2,958 passed, 0 failed, 37 tracked expected failures.
- Leak sweep at `cebeed739`, both adapters: only known findings; all planted defects caught (drizzle).
- Unit project, mostly at `0fb91d4b2`, split over several runs. Tests in 18 files failed;
  each file is fixed and passed when run again.
- Typing differential, entry surface, corpus storage names at `ec6156e32`: pass.

NOT run here: the rest of vitest's `corpus` project (stopped: two heavy runs at once only gave timeouts and dead
workers), and `compile-sweep`, which is off by default. CI has to show those.

## Not started

1. Registry, membership and partnership by context, with the comparison test. `loom.foreign-name-clash#link-event` is
   still refused: `linkEvents` exempts by declared name, so lifting it needs the context of the emit.
2. Two hosted projections of one name in `delivery.ts`; `OrgFounded`; `homesOf` once `claude/field-rules-everywhere` is on main.

## For the attack review

- Any other check that compares a name with something outside the view (see "The price").
- A name put into a string during enrichment: it would keep `Billing$Kind` or `Billing.Placed`.
- The settling statements run at every relay pass, one per old name and listener.

## Issues filed

#9022 migrations (the branch fixes it), #9023 and #9024 unions (fixed), #9026 a timer takes the first of two events.
One finding was sent to the coordinator by message only.
