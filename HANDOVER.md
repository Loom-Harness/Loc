# Handover: architecture lead (ARCHLEAD), 27 December

The role: write briefs, split work into lanes, read each head for its design, rule on
language questions, keep issues current. It builds nothing, approves no PR, arms no merge,
edits no workflow. Dates below are estimates. Security details are not in this file.

## Rules I worked by
- Before a ruling, read `docs/target-language.md` and the decision's "Rejected" section. I was
  wrong four times when I did not (latest: `OUTBOX_MAX_ATTEMPTS`, settled by §5).
- Owner: explicit over magic, one way, few words; no upgrade path before v1 (a fresh
  database); quality before date; messages of three sentences.
- Mask and tenant findings travel by message only, with neutral words on GitHub until merged.

## Plan (item, session, expected on main)
| Item | Session | Date |
|---|---|---|
| Train R (#8959), V13 with #5826 | FIX1, FIX3 | 28–29 Dec |
| #5824, #5809, #5179 + #3380 | LANG1, ARCHB9, ARCHA2 | by 31 Dec |
| #8825 re-mint: lane A step 2 + #8878 + #8873 + child-table `tenant_id` | ARCHB10 | 10 Jan |
| #8825 lane B steps 2–5 + document/idempotency columns, saves, purge | ARCHB4 | 10 Jan |
| `decimal(p, s)` #7062, in the re-mint | TC4 | 10 Jan |
| Rewrite pass (tenant, resources, schema, access word) | CODEMOD | with the re-mint |
| #8923 alone after #8825 and #8866; then #3844 | TC4, LANG1 | 11–12 Jan |
| #8824 landing 2; landing 3 (`rowSecurity: on`, default off) | BUG15 | 30 Dec review; 12 Jan |
| #8690 slice 2; slice 3 with #8870 | ARCHB9 | 6 Jan; 14 Jan |
| #8689 | ARCH2 | 12 Jan |
| #8682, then operations on parts | ARCHA2 | after #5179 |
| #8918 | MASK1 (Sonnet), ARCHB4 reads | 12 Jan |
| #8924 then #8063 (fixes #8976) | LANG1, ARCHC reads | 14 Jan |
| #8903 | CODEMOD | after the pass and #3844 |
| #7877/#7878 remainder, eight slices; then #7753 | ARCHA3 | 15–18 Jan |
| #8270 | ARCH1 | 15 Jan, alone |
| #7449, #7747 | CODE1 | 26 Jan, the last piece |

## Open design questions
- #8924: LANG1's second version is accepted (the reference carries its context). Not yet
  shown: the corpus fixture for #8976, and that ARCHB10 knows before the re-mint.
- Operations on parts: ARCHA2 owes a note on gates and masks on a part operation, `emit`
  inside one, one calling another, event-sourced. Nothing built.
- #8824: the rewritten note (opt-in) has not been re-read by me. Check which parts of
  landing 2 only served the policies and left the default path.
- #8690 slice 3 builds on BUG15's `Work`; BUG15's steps 1–3 land first.
- #8682: `contained_as` only where a part is contained twice in one owner; the migration for
  "a second clause is added later" must be a migration-evolution row.
- #8689: the `plain` import slot is scaffolding; it must be gone with the last step.
- Workflow `on(cmd)` (#8946) is after v1 by the owner's word.

## Reviews still owed (design reads)
- ARCHB10 step 2 after it merges train R: it asks for a go before pushing. Its #8873 branch
  had four reds TC4 saw (`census-reach`, three migration tests); not yet raised with it.
- ARCHB4: each of its five steps, one head each; ARCHC attacks each.
- TC4 `claude/7062-decimal-size`: not read by me; browser and booted legs were running.
- TC4 `claude/8923-word-operators`: read when #8825 is on main.
- LANG1 `claude/lang1-internal-operation` (@01a23e38b7, with `internal` on create/destroy).
- ARCH1 `claude/write-draft`: cleared; with FIX2, train 11. UI1 reads it too.
- ARCHA2 #5179: cleared at 7a6dc9a09d; later commits (copy id, lost write, copy rule
  without exception) read by report only. ARCHC must re-clear the last one.
- ARCHB9 #8690 slice 2, ARCHA3 slices 1–8, CODE1's branches, MASK1 #8918: none read yet.
- WEB1 `loom.containment-order-lost` (trains 11, 12): accepted on report, not read.

## Who reviews what
ARCHC reads and attacks anything a gate, mask, tenant or store lets through; LEAK1 attacks
after it. ARCHA2 reads save-side part work. ARCHB4 reads provenance. UI1 reads React writes.
FIX1 takes architecture branches, FIX2 and FIX3 the bug trains.

## Traps
- A cleared head is not a tested head: most clearances rest on the lane's own report.
- Lanes A and B share one classification (ARCHB4's three-class plan fact); ARCHB10 must not
  make its own.
- #8923 must land after #8866 or provenance ids move.
- CODEMOD's pass runs once, at a word from this role, after V13 and with lanes A and B
  output-stable; `header-settings` and `removed-settings` left the pass with #5826.
- LANG1's #5811 branch is red until the pass runs.
- Two workflow comments in `behavioral-e2e-elixir.yml` wait for the owner's bundle.
- The local checkout of this session was thousands of commits behind; read heads by sha.
- Part order on tables is by id (UUIDv7); nothing may add an `ordinal`.
