# Handover: LEAK1 (security review and attack sweep)

Written 2026-12-27. Security findings are not described here: this repo is public.
The coordinator has the open ones by message.

## Running the leak probes

- `npm run test:leaks` is the whole attack sweep (about 5 min; needs `cd test/behavioral && npm ci`).
  One model: `cd test/behavioral && node run-leaks.mjs <name | path.ddd>`.
- The sweep reads the compiled `out/`: run `npx tsc -b` after every `src/` edit.
- `--planted` (branch `claude/leak1-planted-defects`) plants one defect per kind of
  check and fails when the sweep misses it.
- `npm run test:leaks-mikroorm` needs a Postgres at `DATABASE_URL`.
- `LOOM_SWEEP_TRACE=<file>` writes every request and answer; use it with one model.
- The conformance gate is `npm run test:conformance-gate`. Both run nightly in
  `conformance-attack-nightly.yml`.

## Extending them

- A new model: put a `.ddd` in `test/behavioral/leaks/`. Its extern files go in `leaks/hatches/`.
- What must hold is read from the declarations in `src/conformance/sweep-facts.ts`.
  Never read a plan fact there: the sweep would then share the compiler's mistakes.
- The attacks are in `src/conformance/sweep.ts`; planted defects in `test/conformance/sweep-plants.ts`.
- `known-leaks.json` may only shrink. An entry needs its issue, or the reason it is declared.
- `LOOM_NOT_REACHED_UPDATE=1` rewrites `not-reached/` for the models swept.
- The sweep does not seed masks or tags on event fields: a model with only those is
  skipped as "nothing to protect". The fixtures `hidden-dead-letter` and
  `read-audit-dead-letter` cover the stored event instead.
- Attacks by hand: generate the model, boot `host/boot.ts` on PGlite with the mock
  issuer (`oidc-mock.mjs`), call routes with `test/support/bearer.mjs` tokens.
  The coordinator has my runner by message.

## Branches

| Branch | Head | State |
|---|---|---|
| `claude/leak1-8376-dead-letter-reads` | see the coordinator's message | #8376; stacked on `claude/archc-context-labels` 315f65b62a; needs a train |
| `claude/leak1-planted-defects` | 611ae80a13 | given to train 11 (FIX2) |
| `claude/leak1-8893-list-claim-paths` | 77819b6965 | #8893; given to trains V13 and 11; stacked on the #8783 branch; in no train head yet |
| `claude/leak1-8821-outside-fetch` | b42427d042 | #8821; in `claude/train-v13` |
| `claude/leak1-8699-sweep` | 13cd7b2f75 | in `claude/train-v13` |
| `claude/leak1-extern-write-rules` | 972a82ace3 | in `claude/train-v13` |
| `claude/leak1-6853-frozen-warning` | fb0ab2686d | in `claude/train-v13` |
| `claude/leak1-8783-list-claims` | fb14100224 | #8783; train R |
| `claude/leak1-upload-limit-ui` | 4e1a4653fa | React refuses a file over the upload limit; not on main, no PR, in no train |

Other `claude/leak1-*` branches are on main or abandoned (`leak1-conform-corpus`, PR #8046 closed).

## Clearances

Given, after attacks on booted apps:

- `claude/page1-unknown-input` @ 7ea6c26266. Accepted: a body on a bodyless route is
  ignored (RS-39, RS-50); audit entries copied out are a documented limit.
- `claude/bug15-cache` @ 45cc735ce1.
- `claude/archc-context-labels` @ 315f65b62a.

A clearance holds for that head only. Compare the code again when a train merges it.

Owed:

- BUG15's landing 2 of #8824, about 30 December. Row-level security is opt-in per
  context and off by default; the generated filters are the guarantee in both states,
  so attack both.
- Running node apps on what landed last: sign-in without the dev stub (V12) and train 10.
- When `claude/archc-context-labels` is on main: add a sweep model and a planted
  defect for it.

Not started: #8310 (may need a design answer first), #7721.

## Traps

- `LOOM_*_UPDATE` runs rewrite whole lists. Read the diff before you commit it.
- A new corpus fixture also needs: the wire golden, the `probe-census.not-probed` file,
  the API-caller census and the authorization-gate census.
- Run `test/system` alone with 2 workers; the generator suites and it take about an hour each.
- The push hook checks the branch checked out in the main clone, not in a worktree.
  Push from there, in the background (5 to 20 min).
- Revert a mutation from a file copy, and never mutate the tree a suite is running in.
- Word commits, fixtures and docs of a security fix neutrally until it is on main.
