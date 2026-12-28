# HOME hand-over (28 December): #8924 with #8063 and #8976

Session: https://claude.ai/code/session_01EvP37JPDC1imFhoKSkvAov. The design is points a) to e) of
`HANDOVER.md` on `claude/handover-lang1`. No PR: a review comes first, then a train.

## State

`claude/lang1-foreign-home` at `dcc3e93cc` holds a) to c). It contains `claude/train-arch-s` at
`128ed29ef`; that train is on main now, and the branch merges cleanly into it. d) and e) are not started: they go on a
second branch on top.

- A lowered reference to another context's declaration carries that context: id, enum, record and
  value-object types, a fold's or subscription's event, the aggregate of an `exists`, a join table's
  target. Own and root references carry nothing (`src/language/foreign-context.ts`).
- One lookup: `homeOf` (`src/ir/util/home-of.ts`) and `aggregateAt` (`src/ir/plan/declaration-home.ts`).
- The three sibling pools are gone. A context has `foreignTypes`: the foreign types it reaches,
  grouped by home (`src/ir/enrich/foreign-types.ts`).
- `test/system/declaration-home-census.test.ts` counts the searches by name left per file; a count
  may only shrink.
- #8976: fixture `test/fixtures/corpus/namesake-contexts.ddd`, two contexts with an event, enum,
  record and aggregate of one name; `Billing.Order id` references `sales.orders`.

## Checked

On `dcc3e93cc`, all green:
- the full unit, corpus and mocked suites, and the compile sweep;
- the fixture booted on Drizzle and on MikroORM, both equal to the wire golden.

Earlier: the census was mutation-proved, and output was compared before and after on both adapters
(3,997 cells, no difference caused by this change). That comparison ran on `c7cec2de0`, before the
merges and the last edits (frontend contract, `homeOf`); since then the frozen output locks and the
suites hold the output, and the comparison was not repeated.

## For the reviewer

- `test/generator/_walker/walker-model-equivalence.test.ts`: each home is asked only about the enums
  and value objects it reaches, which narrows the probe.
- Two frozen emitters changed mechanically (`dotnet/bcl-collision.ts`,
  `elixir/vanilla/changeset-emit.ts`), declared in `test/system/frozen-emitters.ledger`.
- The fixture fails on the frozen backends as declared in its sidecar: #6860 (four of them) and #6288
  (Elixir does not compile it; it does not without this change either).

## Left of a) to c)

- `homesOf` (`src/ir/plan/mask-scope.ts`) and its three readers still search by name.
- The files in the census's `KNOWN` list, `declaringContext` in `delivery.ts` and
  `consumer-inbox.ts`, and the frontend contract's enum and value-object lists, keyed by name.
- Comments that still speak of sibling pools: `src/generator/python/py-columns.ts:19`,
  `src/generator/flutter/forms-emit.ts:771`, `test/fixtures/corpus/vo-cross-context.ddd`.
- Two foreign ids of one name in one context are not refused. The keys are right, the brand names in
  the generated code coincide; d) settles it.

## d) and e)

- d) Idea: one view transformation per context that renames the clashing foreign declarations and
  their references once (`SalesKind`), so that no emitter changes. Then `loom.foreign-name-clash`
  goes, and frozen targets refuse the new form.
- e) `EventSubscriptionIR.eventContext` is there, but no target reads it. It is a debt row in
  `test/system/inert-ir-field-census.test.ts`; delete the row when dispatch matches on it.

## Traps

- Nothing disagrees with SCHEMA (`claude/8825-schema`), but expect textual conflicts in
  `migrations-builder.ts`, `ui-spec.ts`, `lower-expr.ts` and `probes.ts`. Their `referencedTable(t)`
  returns the table only: keep `fkRefContext` / `refContext` when merging.
- `ir/enrich` may not import `ir/plan`; that is why `homeOf` lives in `ir/util`.
- Run the unit project in four parts with three workers (100 minutes), the corpus project in four
  parts (65 minutes). In one piece they pass the two-hour job limit or run out of memory.
- The push check looks at the branch checked out in `/home/user/Loc`. A refusal skips the whole
  command, so commit and push in separate calls.
