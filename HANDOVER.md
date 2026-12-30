# Handover of names8: lookups by the bare name (#9079, #9040, #9026, #9039)

The issues are claimed. Each piece is its own PR; a frozen target keeps its output. Neutral wording in public.

## State

| Piece | State |
|---|---|
| 1. Registry, membership, partnership (and `OrgFounded`) | PR #9088, ready, auto-merge **off** until the coordinator's attack review. Branch `claude/registry-by-context` |
| 2a. Two hosted projections of one name | PR #9089, auto-merge on. Two hosted workflows were refused before |
| 2b. `homesOf` | not started, see below |
| 3. #9026, #9040 | only the claims of `user { }` are done, in #9088 |
| 4. #9039 | not started |

## What #9088 leaves for the next pieces

- `refuseAmbiguous` (`src/language/validators/ambiguous-names.ts`) refuses a bare name several
  contexts declare, with the qualified spellings: code `loom.ambiguous-name`. Use it for #9026 and #9040.
- `exists`, `tenancy using`, `membership using`, `partnership using` take `Context.Name`.
  `QUALIFIABLE_SLOTS` in `ddd-scope.ts` is the list of slots; `TimerSource.event` is not in it yet,
  and its grammar takes a bare ID.
- A macro writes a reference as text. `Context.Name` in such a text resolves in the typing pass
  (`decl-index.ts` `find`) and in lowering (`writtenIn`, `lower-types.ts`).
- The helper `test/_helpers/namesake-context.ts` qualifies the claims and the bindings itself.

## 2b, `homesOf` (`src/ir/plan/mask-scope.ts`)

- Today a name the context does not declare is asked of **every** context that declares it, and the
  labels are joined. That hides more, never less. A namesake in an unrelated context can add a refusal.
- Do not narrow it by the types' `context` alone: two kinds of type lack it, so a narrowed lookup
  could hide less. Over the corpus these are the only ones: the row a `send` of another context's query
  answers (`query-send`: `Catalog.Product`), and the row a typed api call answers (`api-call`,
  `api-call-auth`: `Orders.Order`; built from `opDef.responseType`, `lower-expr.ts` near line 3414).
- So first set `context` on both in lowering. The second is also the first row of the table in #9040
  (`'Order' has no declared 'OrderResponse' record`). Then add a census: a type in a context's IR that
  names an entity or value object of another context carries that context. Then narrow.

## 3, #9040

- A macro's `of:` argument is looked up in one map by name, last declaration wins:
  `resolveRef` and `buildInventory` in `src/macros/expander.ts` (`change-audited`, `scaffold-get`,
  `scaffold-get-find`). The host's own context should come first; two foreign ones are refused.
- `listener-cause`: the site a `with currentUser = cause` block logs.
- Pages that name an aggregate bare: most of the `KNOWN` list in `scripts/namesake-sweep.mjs`.
  An entry that no longer differs fails the sweep, so take it off in the same PR.

## Checks, and how long

- `npx tsc -b && node scripts/namesake-sweep.mjs` (570 models, about 15 min; takes directories as arguments).
- After a rebase run `npx tsc -b` first: the CLI tests fail on a stale build.
- The push hook takes some minutes. A new diagnostic needs a fixture file in
  `test/system/diagnostic-firing-fixtures/`, a line in `code-docs/`, and `NAMESAKES_ADD` where a namesake
  changes its message.
- #9088, head `696532532`: the first CI run failed on seven censuses, two tests and one cache golden; all fixed in
  that commit, whose CI was still running. The by-id cache keys get another hash: the tenant type has a context now.

## Unproven

- #9088 was not run on a real Postgres by hand; its behavioural legs run in CI.
- A namesake of the registry in the registry's own subdomain was not tried on `main`.
