# Regeneration over edits: what exists, what is left to plan

Research of 26 December 2026 against `origin/main`. One local trial was run on a scaffolded node project; no suite was run and nothing in the repository was changed besides this file.

## Finding: two of the three commands are already built

`generate system --merge` and `--check` shipped on 16 November (`src/cli/generated-line.ts`, one commit, `c316152d09`). The row in `docs/target-language.md` section 10 still says `after v1` for all three commands; only `ddd eject` is unbuilt. The decision record is `docs/decisions/D-NO-READ-BACK.md`, the user guide is `docs/tools.md` → "Regenerating through git".

## The three things reported as not found

| Question | Answer |
|---|---|
| Is there a tracking issue? | #5395 (story: 3-way merge, labelled `in-progress`, last updated 16 November) is the record for `--merge`; it looks finished and stale. No issue exists for `ddd eject`. Related and open: #3946 (packages for hand-written code), #3468 (no gate proves an edit survives a model change), #5389 (small generated files), #4066 (escape-hatch redesign, parent). |
| How is the merge base found? | Decided and built: each `--merge` writes a generated commit holding only the output folder, with trailers `Generated-from: <HEAD>` and `Generated-into: <out>`; its parents are the earlier generated commits in the branch's own history. The merge is a plain `git merge` of that commit. No branch, ref, hook or ledger file. `--check` compares the model's output with the last generated commit and exits 1 when they differ. |
| How big is what remains? | About 12–22 pull requests, 1–2 weeks for one lane (table below). Confidence medium; `eject` is the uncertain part. |

## Local trial (node, `ddd new --template crud`)

| Step | Result |
|---|---|
| First `--merge` | Generated commit plus a merge commit |
| Hand edit in a generated file, then a new field in the model, `--check` | Exit 1, names the stale generated commit |
| Second `--merge` | Merged cleanly; the hand edit survived and the new field reached the generated files |
| A package added by hand to the generated `package.json`, then another model change, `--merge` | The package survived; `--check` exit 0 |

So "packages a user adds go in the real manifest" already holds through the merge. The trial used a build of `main` from earlier the same day.

## What is left to plan

| Item | State | Size (pull requests) |
|---|---|---|
| `ddd eject <file> <unit>` | Not built; no issue. Decided: writes the hand-written file from the generated body in the `(record, ctx)` form, rewrites the unit to `extern`, refuses when the file exists. | 8–15 on node and React |
| `renovate.json` scaffolded once | Not built (no mention under `src/`) | 1–2 |
| Reference page and issues brought in line | `docs/target-language.md` row says `after v1` for shipped commands; #5395 open; #3946 and #3468 probably answered by `--merge` and `test/cli/regen-replay/` | 1–2, plus closing issues with evidence |
| Coarse conflicts in large generated files | #5389 open; a one-line edit in a file that holds every aggregate conflicts more often | Not sized; mostly a frozen-frontend problem |
| Agent and playground surface | `--merge` is CLI only; the tool catalog (`loom_generate`) has no merge | 1–3, if wanted |

## Open design points for `eject`

1. **Which units.** The hand-writable units are command and query handler bodies, aggregate operation bodies, UI functions and UI components. Port adapters and the frame are always hand-written, so there is nothing to eject. Decide whether v1.x covers backend units only.
2. **Is the generated body already in the hand-written shape?** The decided rule says a Loom body and a hand-written body differ only in who builds `ctx`. If that holds in the node emitter today, eject is close to a file move; if the generated body reaches things `ctx` does not offer (other repositories, the transaction), eject needs its own renderer. This has to be checked in the emitter before sizing further.
3. **Rewriting the model.** Turning the unit into `extern` is an edit of the user's `.ddd`. `ddd patch` and the source printer exist; decide whether eject edits the file or prints the patch.
4. **Gates stay in the model.** `requires` and preconditions must remain on the `extern` header so the wrapper keeps enforcing them; the body's invariants and emits need a stated rule.
5. **Frozen targets.** Eject renders target code, so it is per-language work, unlike `--merge`. Frozen targets would refuse it.
6. **Interplay with `--merge`.** After eject the generated file disappears from the next generation and the hand-written one appears; confirm the merge treats that as a clean delete plus an untouched user file.

## Known limits of `--merge` as shipped (from `docs/tools.md`)

- Needs a git work tree and committed model files.
- A re-signed hook merges silently on Elixir (the hook takes a map); on .NET the compiler catches it.
- Two branches adding imports at the same line conflict, as in any source.
- Not examined here: what a formatter run over generated code does to later merges, and whether the replay tests cover a compiler upgrade between generations.
