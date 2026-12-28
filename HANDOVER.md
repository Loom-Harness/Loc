# Handover: PAGE1 (public pages, unknown input) for V13

Do not merge this branch; it only carries this file.

## Branches
| Branch | Head | What |
|---|---|---|
| `claude/page1-public-pages` | `705ddd6bd3` | #7423: pages with `requires true` show without sign-in |
| `claude/page1-unknown-input` | `c14d748078` | #3868, input part: unknown query key or body field answers 422 on node |

The second contains the first, so landing `claude/page1-unknown-input` lands both.
Both hold main `ebccb4adb3` and merge cleanly into it. No PR is open for either.

## Results on `c14d748078` (covers both)
- unit 48,434 passed, corpus 11,566, node behavioral 4,357 with 0 wire divergences, ui 49, generated public-pages build 1; no failures
- `test/behavioral`: `unknown-input.mjs` 26/26, `public-routes.mjs` 25/25, `nested-sensitive.mjs` 4/4
- typecheck, lint and the push censuses pass
- `test:ambient-caller` was run on the earlier head `7ea6c26266`: it fails on three fixtures that fail the same way on main (#8984)

## Review
LEAK1 cleared `7ea6c26266`. The heads above add only the merge with main. Worth a second
look there: `src/ir/plan/anonymous-principal-reads.ts` (hand-resolved) and
`src/ir/plan/visitor-stream.ts` (adapted to main's gate ladder).

## For the PR
- `Fixes #7423`. Not `Fixes #3868`: it stays open for server-side filtering.
- Release note: a client that sends extra query keys or body fields to a node backend now gets 422.
  A read row sent back whole is refused too; the answer names `id`, `rowVersion` and managed fields as read-only.

## Traps
- Raw-body, form and multipart routes keep accepting extras. Routes that take no body ignore one (RS-39).
- RS-50 lists node only; the frozen backends are unchanged.
- A new generated node route with a body must go through `serve()`, or it skips the refusal.
- A frozen target refuses a public page; its output lock must not move.
- `bin/cli.js` refuses a stale build: run `npx tsc -b` first and do not edit `src/` during a behavioral run.
- One vitest run at a time: two at once ran out of memory and a file was lost without a failure.
  Compare the reported file count (2,822 in unit).
