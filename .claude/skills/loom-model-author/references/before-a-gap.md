# Before you call it a gap

## Checklist

1. Search `references/idioms.md` for the thing you were trying to say.
2. Search `docs/how-do-i.md` and `docs/stdlib.md`.
3. Grep the corpus for the keyword: `grep -rn "<word>" test/fixtures/corpus examples --include=*.ddd`.
4. Run `loom_hover` / `loom_quickfix` (MCP) on the refused line, or read the diagnostic's
   suggestion to the end: many name the construct you need.
5. Try two other spellings (header vs body, `let` vs inline, criterion vs inline filter).
6. If a macro (`has routes`, `has crud`, `has pages`, `has handlers`) generates something you
   do not want, look for the override before you drop the macro: a route at the same path, a
   page or a crud member of the same name takes the generated one's place
   (`docs/scaffold-macros.md`).
7. Check the known gaps below and `gh api -X GET search/issues -f q='repo:Loom-Harness/Loc is:open <words>'`.

A gap report quotes the exact diagnostic (code + text) and the spellings you tried.
If the issue exists, comment on it with your case instead of filing a new one.

## Known open gaps (workaround → issue)

Re-check the state with `gh api repos/Loom-Harness/Loc/issues/<n> --jq .state` before citing.

| You want | Today | Issue |
| --- | --- | --- |
| A `for` loop in an operation body | `map`/`where`/`sum`, or a workflow | #3380 |
| Change a field of one part through `let` | Rebuild the part list, or remove + re-add | #5179 |
| `create` that takes a list, assigns, or a named create | Create, then an operation; or a workflow | #5809 |
| Optional sign-in (`currentUser` maybe absent on a public route) | Two routes, or require sign-in | #7423 |
| `.any(…)` over parts inside a query | Make the part its own aggregate, or filter in memory | #7424 |
| Optional-parameter filters in a query | One criterion per combination | #4160 |
| `contains` on a `string[]` field in a query | A part or a join aggregate | #5246 |
| One consistent absence / nullability model | Be explicit with `?` and `firstOrNull` | #4120 |
| An operation only the system may call | `requires currentUser.isSystem` when a reaction or timer calls it; for one a handler calls for a user, route the handler at the operation's own path (SKILL.md, "A value the caller must not choose") | #3844, #4053 |
| Gating the canonical create of an event-sourced aggregate | Gate the command workflow that creates it | #3484 |
| An `X id` into another context on a `shape: document` / event-sourced aggregate (message mentions tenants even without tenancy) | Keep that aggregate relational, move it into the target's context, or store a plain key | #5565; opt-out `unchecked` planned in #7484 |
| `unique` on a `shape: document` aggregate | Relational shape for that aggregate, or check in a workflow | #7451 |
| Compile errors for provably wrong models (undeliverable listener, weaker workflow gate) | Review by hand | #7425 |

## Accepted silently (be careful)

| Spelling | What happens | Issue |
| --- | --- | --- |
| `xs.first(pred)` | Predicate dropped | #7426 |
| `"${x}"` | Emitted literally | #7443 |
| `header "Authorization"` binding | Accepted against the target language | #7445 |
