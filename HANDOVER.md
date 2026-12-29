# HOME-4 hand-over (29 December): #8924 d) with #8063, two declarations of one name in one deployable

Branch `claude/8063-shared-names`, on top of `claude/8924-foreign-names` @ `21bc1e441`. No PR. The core of d) is built
and runs on node with both adapters; the list under "Left" is not done, the attack review included.

## How it is built

- `src/ir/plan/shared-names.ts` decides the names (`sharedNames`, `withSharedNames`);
  `src/ir/util/renamed-declarations.ts` renames declarations and references. `namedView` (`src/system/deployable-view.ts`) puts it on `deployableView`;
  `viewForEmission`, `renderSystemOpenApi` and `systemBriefs` read it. A frontend takes the names of the backend it targets.
- Enum, value object: renamed (`SalesKind`), `declaredAs` keeps the model's name for message ids
  (`modelTextType`, the frontend contract's `declaredAs`).
- Id: only the type is renamed (`typeName`, read through `idTypeName`); tables, foreign keys and lookups go by
  `targetName` and `context`.
- Event: its NAME in the view is `Sales.Placed`, so every stored or shown text is right as it stands. `eventIdent` is the
  one place it becomes an identifier. A place that forgets it fails generation or `tsc`; it does not store wrong text.
  Event-sourced streams write `declaredEvent`. `eventKey` leaves a qualified name alone.
- Before a deployable is chosen (enrichment, validation, schema) types were looked up by bare name. `withUniqueValues`
  gives namesakes `Billing$Total` for those three phases and `withDeclaredValues` takes it back. Anything that writes such
  a name into a string there needs `bareValueName`; I found three (the two `inspect` texts, `enumOf` in migration
  steps, which is hashed into the applied-migration ledger).
- Rows written before a clash: `bareRows` / `settleBareRowsSql` (`src/ir/plan/delivery.ts`), run at the start of every
  relay pass. One event of the name for that listener: the row is renamed. Two: it is parked. An inbox claim under the
  old consumer key still counts (`inboxClaimSql`, `namesakes`).
- Refusals: `shared-name-checks.ts` (`loom.foreign-name-clash#prefixed`), frozen targets by `name:shared@deployable`.

## Where it differs from the rule sent, for the coordinator to accept or change

1. An event keeps its DECLARED name as a union tag (`variantTag`), in the stream and in any other union. Rule 3 says
   tags follow the generated name, but the stream element must keep `Placed`, and one function writes both.
2. Rule 1 says accepted models keep their output. A model where context A declares `Kind` and hosted context B uses
   `C.Kind` was accepted and generated B against A's `Kind`. It now gets `CKind`. No corpus model has this shape. For
   the same reason a frozen target now refuses that shape.
3. On MikroORM an outbox row names no listener, so a bare row is parked as soon as the deployable raises two events of
   the name durably, even if only one is heard.
4. A parked ambiguous row has the bare type, so neither context's `DeadLetter` page lists it (each lists its own event
   names). The operator's command does. Nothing tells whose masks would apply.
5. Two messages of `loom.foreign-name-clash` stay for records (`checkNameClash`). I could not write a
   model that reaches them: a foreign payload record is an unknown type in a field.

## Shown

- `test/fixtures/corpus/shared-names.ddd`: both contexts hosted, an unhosted third one's id beside an own aggregate,
  folds, a reaction, dead letters, retry, an event-sourced stream. Golden from drizzle; MikroORM matches it with the
  known waiver for a dead letter's destination. The served document matches the reference, the mapped columns match
  the migrations.
- `namesake-contexts` matches its golden on both adapters, `namesake-event-tenancy`, `dead-letters-two-contexts` and
  `channels-broker-relay-fold` on drizzle (run on the first commit, not repeated after the second).
- `test/ir/shared-names.test.ts`: names, order, the prefix refusal, the frozen refusals, the bare-row statements (their
  text only, never run against a database).
- Comparison of 1,098 cells and the wider unit suites: see "Last run".

## Last run

- Comparison at `93765c9c8`: no cell differs from `21bc1e441` (1,098 cells, 40 of them refused). After it I moved the
  rename engine to `src/ir/util/renamed-declarations.ts` (enrichment may not import `plan/`); since then only
  `namesake-contexts` was compared (same) and `shared-names` run on drizzle (golden matches). Repeat the comparison.
- Unit: the whole of test/ir, test/language, test/platform and test/system did NOT finish: I stopped it after ten
  minutes and re-ran only the parts below. What it had reported and I fixed: layering, the ambiguous text owner, the
  module-global list, the optional-member lists (check the reasons).
- Still failing, known: `api-caller-census` and `authz-gate-census` for `corpus/shared-names` (the sidecar needs its
  `authzLadder`, and rows for calls the fixture does not make; `dead-letters-two-contexts.corpus.json` is the model),
  `diagnostic-firing-census` "loom.foreign-name-clash fires" (its model was a lifted form; use the prefixed one from
  `test/ir/shared-names.test.ts`). test/generator, test/conformance and test/e2e were not run at all.

## Left

1. The bare-row migration case on a real database, both adapters: a stored `Placed` row before the clash, one listener
   and two; the inbox claim under the old key.
2. A fixture through the loopback broker (`channels-broker-*` are the models to copy): two namesakes on two channels,
   and a consumer that hears both. The envelope code in `emit/channels.ts` (`qualified`) has not run.
3. React: a ui that uses both types and listens to both events; the contract, the zod schemas, the frame
   switch and `declaredAs` message ids have not run with a renamed type.
4. `ddd diff`: a union tag that changes because `contexts:` was reordered is breaking, with a test. Docs: the order of
   `contexts:` decides (`02-systems-and-topology.md` "Foreign names" and its ui table, `target-language.md` row 38).
5. `loom.foreign-name-clash#link-event`: still refused. `linkEvents` exempts by bare name; key it by context first.
6. Each change shown to fail when reverted: not done for any of it. Then the corpus suite, the leak sweep
   (`npm run test:leaks`, `-mikroorm`), and the attack review.
7. Census lists the new members touch: `ir-types-optional` (`declaredAs`, `typeName`, `targetTypeName`,
   `sharedByTenants` for `foldSharedEvents`), the unsupported register and `diagnostic-firing-table-keys.txt`.
8. From the original order, not started: registry, membership and partnership by context with the comparison test;
   two hosted projections of one name in `delivery.ts`; `OrgFounded`; the rest of the census lists; `homesOf` once
   `claude/field-rules-everywhere` is on main.
9. Two anonymous unions that differ only in which namesake they hold share one synthesized payload name in enrichment
   (`monomorphizeUnions`). Not looked at.

## Tools

`corpus-gen.mjs <root> <out.json>` and `corpus-cmp.mjs a b` as in the HOME-3 hand-over (`MODELS_ROOT` = a worktree of the
base with its own `out/`, `N` = workers). `dump.mjs <file.ddd> <deployable> [Context out.json]` prints the names and one
context of the view. A local Postgres 16 is enough for the MikroORM leg (`DATABASE_URL`).
