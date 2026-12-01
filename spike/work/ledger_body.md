**What this is.** One entry per row of the owner's rulings log (the "Rulings log" comments on #5438, rows 1–701 as of 2026-12-01), with a status. The machine-readable copy is [`spike/rulings-ledger.json` on branch `spike/spec1-rulings-ledger`](https://github.com/Loom-Harness/Loc/blob/spike/spec1-rulings-ledger/spike/rulings-ledger.json). The table follows in the comments below, in row order.

**How to read it.**
- `ruling` is the log's ruling cell, copied verbatim. `ruling_wording` in the JSON says whether that cell is the owner's own words (`owner-verbatim`, 184 rows) or the log's wording (`log-wording (paraphrase)`, 520 rows; any owner quotes inside it are listed in `owner_quotes`). Nothing was reworded or "fixed". The JSON also keeps the log's other columns (Effect, Settles, Where it lands, …).
- `question` is a one-line restatement written for this ledger. Where the log had a question column it is a shortened copy; otherwise it is derived from the row.
- Status values: `in-force`; `replaced-by:N`; `narrowed-by:N` (amended, refined or partly replaced; the rest still holds); `withdrawn`; `process-only` (no language content: lanes, ordering, sessions, budget, CI); `built:#PR` (only where the row names a merged PR and GitHub confirms it was merged).
- Where an entry's status rests on the owner-approved digest ("Rulings as they stand", row 415, https://github.com/Loom-Harness/Loc/issues/5438#issuecomment-7078917824) and not on wording in the replacing row, `status_evidence` in the JSON says `[source: the owner-approved digest, row 415]`. This applies to 64 entries.
- Where the ledger and the log differ, **the log wins**.

## Counts

| Status | Rows |
|---|---|
| in-force | 475 |
| narrowed-by | 92 |
| process-only | 78 |
| replaced-by | 52 |
| built | 4 |
| withdrawn | 3 |
| **total** | **704** (701 numbers; 93, 175 and 556 each appear twice) |

| Area | Rows |
|---|---|
| workflows+compensation | 114 |
| plan/process/CI/budget | 94 |
| page shell+UI | 75 |
| API+contract+OpenAPI | 57 |
| eventing+channels | 54 |
| hand-written code (extern/ports/webhooks) | 54 |
| boundaries+contexts | 46 |
| authorization+sharing | 46 |
| tenancy+identity | 36 |
| conformance gate+Surface | 26 |
| built-ins | 25 |
| principles/process | 21 |
| migrations+storage | 17 |
| scaffold macros+capabilities | 14 |
| targets+freeze | 10 |
| Money | 7 |
| requirements+traceability | 7 |
| other | 1 |

## Conflicts (both rows read as in force; not resolved here)

1. **Row 29 vs rows 621 / 639 (target freeze).**
   > Row 29 (15 Nov): The wide target matrix (five backends, six frontends) is a deliberate asset: every target is an independent check on the architecture, the gates and the decisions. Divergences that surface because of it are the mechanism working. It is slower and that is accepted; narrowing or tiering the targets is not planned

   > Row 621 (1 Dec): "node now, then Bun; node frozen after". node + React/shadcn is the reference until Bun passes every corpus wire golden; then Bun + React/shadcn, and node is frozen like the rest. **Reverses rows 556 and 609.**

   Row 621 names rows 556 and 609 as the rows it reverses, not row 29. Row 639 rules the three-way freeze rule. No row withdraws 29.
2. **Row 56 (ii) vs row 114.**
   > Row 56: **Build both.** (i) An inline call inside a command handler that causes an outside effect: the hint says it runs inside the transaction and names the event-plus-reactor route (one read/effect flag per resource verb). (ii) A non-transactional workflow that can commit partway (a writing loop or branch): the hint says so and names `transactional`.

   > Row 114: **Answers row 107.** A workflow WITHOUT `transactional` is a unit of work: its body works in memory and writes once, at its end, in ONE short transaction. A failure anywhere keeps nothing. There are no hidden early writes — the loop, branch, parent-first and in-place save points go. `transactional`  …

   Hint (ii) assumes a non-transactional workflow can commit partway; row 114 removes partway commits. (Ledger status of 56: narrowed-by:371, which amends the hint text but not this point.)

Pairs where the later row states its own exception (listed for completeness, not as open conflicts):
- **Row 594 vs row 700.** 594: "Stop bloating the language surface" (no new keyword, clause or construct where an existing one, an error or a macro can do the job). 700: "A `write X requires` policy rule" — "One new rule form, chosen by the owner over the no-surface option (handler-only)."
- **Row 33 vs row 277.** 33: "no serious per-language work, keep it obvious, no magic". 277: per-language drift checks (Elixir `--warnings-as-errors`, mypy) — "Accepted against row 33."
- **Row 343 vs row 482.** 343: "No polling timer." 482: "Poll now, notice later if needed." — "(Departs from row 343's 'no polling timer' for this page until then.)" Ledger: 343 narrowed-by:482.

## Gaps

- **No missing numbers:** every number 1–701 is present. Rows 1–13 are in the plan-update comment (https://github.com/Loom-Harness/Loc/issues/5438#issuecomment-6894632554), not a "Rulings log" comment.
- **Duplicated numbers.**
  - **93**: the first row 93 (comment 6926292850) is replaced in place by a second row 93 (comment 6926325391, "Replaces the earlier row 93"). Ledger keys: `93` and `93#2`.
  - **175**: the same pattern (comments 6933152581 and 6933170541). Keys: `175` and `175#2`.
  - **556**: two different rulings. `556` is the tagged-values / `encrypted by` amendment of row 240 (comment 7255697462). `556#2` is the owner rejecting a target freeze (comment 7256036101). When row 621 says it "reverses rows 556 and 609", this ledger reads that as `556#2`. That reading is the ledger's own, not the log's.
- **Rows logged as NOT ruled when written.** The status list has no "open" value, so these carry the status of whatever later row settled them, and each has a note in the JSON: 38, 77, 498, 508, 514, 516, 528, 529, 530, 544, 585, 682 ("open — being rethought"). Some spellings are explicitly left unruled inside otherwise ruled rows: 478 (`fail` in a match arm, settled by 485–486), 493 (override spelling), 587 (withdrawn), 592 (withdrawn).
- **Side rows that are not numbered rows.** Two "528 (still open)" lines sit inside the tables for rows 588–589 (comment 7282881478) and 592–593 (comment 7283827433). They are recorded only as notes.
- **Status changes recorded outside the tables:**
  - row 99 withdrawn (comment 6927625446);
  - row 592 withdrawn (comment 7284106640);
  - row 603 confirmed (comment 7288078429);
  - rows 654, 669 and 672 annotated after design sessions D1/D2 (comment 7323834868). 669 and 672 remain in force; for 654, the second half proceeds with no generated code.
- **Built status is verified only where a row names a merged PR:** rows 15 (#5992), 19 (#5939), 20 (#5937) and 561 (#6614, #6691). All five PRs were checked as merged on GitHub. Many other rows are probably built, but the log does not show it, so they stay `in-force`.

## Verification

- `ruling` is extracted mechanically from the source tables (704 table rows across 234 comments; non-ruling tables in plan/sizing/audit comments excluded), so it is verbatim by construction.
- `area`, `question` and `status` were drafted per row range and then checked:
  - every `replaced-by`/`narrowed-by` target exists and is a later row;
  - targets that do not cite the row they replace were traced to the digest (64, flagged);
  - **40 random entries were spot-checked against their source comments.** Ruling text: 40/40 exact. Status: 38/40 right; 2 corrected (row 467: digest strike → replaced-by:484; row 592: a withdrawal stated outside the tables → withdrawn). That second miss led to a full sweep of non-table comments for "row N is withdrawn/retired/superseded", which found no others. Area/question: 40/40 acceptable; area is a judgment call on about 1 in 10 rows (e.g. promise/probe rows filed under conformance).
- **Not verified:** whether rows marked `in-force` are already built; the `question` wording of rows whose log has no question column.

## Resume note
Branch `spike/spec1-rulings-ledger`, folder `spike/`: raw comment dumps, `work/entries_base.json` (parsed rows), `work/out_*.json` (per-range classification), `rulings-ledger.json` (final). Regenerating from the log is mechanical up to the classification step.


---
_Generated by [Claude Code](https://claude.ai/code)_
