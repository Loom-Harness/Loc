# Handover WEB1 (28 December, 00:45Z). Do not merge this branch.

WEB1 fixed bugs in generated React/shadcn pages. Nothing is unpushed, and no work is half done.

## Branches

| Branch | Head | For | Issues |
|---|---|---|---|
| `claude/web1-record-paged-read` | `a4a71f8b64` | bug train 11; already in `claude/fix2-train-11` | #8884 #8886 #8907 #8909 #8925 |
| `claude/web1-screen-texts` | `187c7c6637` | bug train 12 | #8670 #8935 #8936 #8755 #8941 #8767 #8765 #8949 #8953 #8974 |

All fifteen issues are open, assigned and `in-progress`; the trains' `Fixes` lines should close them.
`claude/web1-component-record`, `-table-order` and `-date-day` are contained in `claude/web1-screen-texts`.

## Train 12 branch

It holds `claude/write-draft` (9182ac3062), `claude/bugx-group12` and `main` up to train R (#8959),
so train 11 goes first. It does not hold `claude/fix2-train-11` itself. Merging that conflicts in
four files, and all four are conflicts between train 11 and `main`, not from this branch:
`emit/integration-tests.ts`, `repository-find-predicate.ts`, `frozen-output/shard-0.lock.json`,
`openapi-rules.test.ts`. They are gone once train 11 has `main` in it.

What a user sees change:
- A failed rule without its own message reads "Not met: <rule name>", in every language (#8755).
- A table taller than the window scrolls in its own box with its header in place; shorter tables,
  phones and print stay as they were (#8670). Before/after: `handover-web1-table.png` on this branch,
  meant for the owner.
- Every other row of a generated list page is lightly shaded (`striped:` now works, #8670).
- Error red is darker, so error text is readable (#8953).
- A `date` shows as its calendar day, without a time (#8974).
- Links, select options, charts and the notification area have real, translatable names.

New refusals, only for models that already lost data or did nothing:
- `loom.containment-order-lost`: putting an existing part behind another element of a part list.
- `loom.action-payload-mismatch`: a lambda that only names an action instead of calling it.

## Proven

- Full suite on the merged tree 7b25ba38bc: 60,076 passed, 1 failed (a message file over its line
  limit). The next commit, 187c7c6637, fixes it by moving the `extern` messages to the `handwritten`
  family. After it only the diagnostic, register and docs tests were run again: 2,619 passed.
- Browser checks on 7b25ba38bc, all passing: `route-read-ui`, `i18n-ui react`, `part-order`, and
  `run-ui` with `react-compile-ui`, `instance-view-ui`, `upload-time-ui`, `write-draft-ui`, `visitor-ui`.
- The new checks for #8935, #8767, #8949, #8755, #8941, #8953 and #8974 fail without their fix.

## Not run

- The docker legs, and the behavioural legs of the frozen backends. #8755 changes the message text in
  13 node wire goldens; frozen backends are compared through `goldenForFrozenRuleTexts`
  (`test/_helpers/wire-record.ts`).
- The rest of the browser corpus after the merge with `main`.

## Left

- Train 12: merge the branch after train 11, run the legs above, open the PR.
- Nothing else is owed by WEB1. New React bugs come from the BUGLIST session's list.
