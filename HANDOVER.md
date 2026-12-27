# Handover: UI1 (page and validator lane), 27 Dec 2026

## Branches

| Branch | Head | State |
|---|---|---|
| `claude/8937-state-now` | `ad30023d03` | Final. In bug train 11 (`claude/fix2-train-11`). Contains the two below. |
| `claude/write-draft` | `9182ac3062` | ARCH1's branch, merged into the one above. |
| `claude/5750-await-writes` | `5a5d9a51d6` | Final. Merged into `claude/write-draft`. |

## What `claude/8937-state-now` does

- #8937, #8816: an action on a live React page, component or store reads the value a
  state has at that moment (`_walker/state-now.ts`, `kit/react/src/platform/use-cell.ts`).
- #8944: a text route parameter is bound as `id = ""` (`react/route-params.ts`).
- #8945: writing one field of a state that may have no value is refused:
  `loom.action-absent-state-write#initial` and `#optional`
  (`checks/absent-state-write-checks.ts`). A store field may start as a constant value
  object; frozen targets refuse that (`default:storeValueObject@ui`).
- #8960: a page may build a context's value object, `Desk.Place { … }`. A name two
  contexts share is `loom.ambiguous-value-object`. Header gates (`requires`, `when`) and
  `observe … when` now take a `CondExpr`, so `when open { … }` parses.
- `src/ir/util/walk.ts`: the arguments of `onClick: Till.take(s.id)` are visited. They
  were skipped before by every collector and by the lowering verifier.

## Proven on `ad30023d03`

- Full suite, all 12 parts: no failures. Types, lint and test typecheck clean.
- Browser: `state-now-ui`, `react-compile-ui`, `write-draft-ui`, `action-ui`,
  `state-types-ui`, `plain-page-ui`, `page-per-path-ui`, `history-ui`.
- Old and new grammar over 2,218 model files: 0 new errors, 0 needing parentheses,
  0 changed syntax trees (compared on `137aa15963`; the grammar rules are unchanged since).
- Reverting the absent-state check or the walk fix fails their tests.

## Not proven

- The branch merged with `main` after architecture train R (#8959). That merge conflicts
  in `src/generator/_frontend/workflows-module.ts`, `test/behavioral/corpus.json`,
  `test/behavioral/run-ui.mjs` (from `claude/write-draft`) and
  `test/system/frozen-output/shard-0.lock.json`. Re-lock that file after the merge.
- Frozen lock entry `fa28538094e28370` changed on purpose: the input now gives its record
  an initial value, where the emitted code had `""`.

## Left

- Train 11 closes #8937, #8816, #8944, #8945 and #8960; its PR text needs the `Fixes` lines.
- #8961: ARCHB9 builds it on its own branch, on top of this one.
- #8923 (word operators) merges after this and adds the row `when a and not b` to
  `test/language/print/gate-print.test.ts`.
- #8670 (shadcn `Table` options) is claimed on `claude/web1-component-record`, not mine.
