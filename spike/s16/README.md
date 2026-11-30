# Spike S16 — durable workflow run rows (wave 6, #6388)

Throwaway spike material; never merged. Report: https://github.com/Loom-Harness/Loc/issues/6388#issuecomment-7289292829.
Branch base: `638b82f681b7bb0ae965b826e3702a2d56e93ca9` (head of `claude/6231-steps-node`, PR #6746). No `src/` edits — everything is hand-edited GENERATED output.

## Files
- `spike.ddd` — the three-step `Transfer` workflow (`first`/`second` undo, `third` final).
- `runs.ts` — hand-written run runtime (would be `http/runs.ts` in the generated project): `_workflow_run` DDL, ordinal steps, CAS advance inside the step's transaction, backward undo, lease sweep, instance read.
- `workflows.generated.ts` → `workflows.edited.ts` (`workflows.patch`): the `create` route runs under a run row; added `POST /transfer-bg` (stands in for a relay-started `on(e)` run: 202 + Location) and `GET /transfer/instances/:id`.
- `schema.sql` — the run-row DDL extracted from `runs.ts`.
- `scenarios.sh` + `helpers.sh` — the SIGKILL/restart scenarios A–E and the planted leak.
- `dup.ddd` (two lone `send Credit` = two steps named `Credit`, no error), `fail.ddd` (`fail` does not parse on main), `match.ddd` (`Done/Rejected/Exhausted` arms unresolved on main).

## Repro (exact)
```bash
npm ci && npx tsc -b                                  # on this branch
node bin/cli.js generate system spike/s16/spike.ddd -o /tmp/s16gen
cp spike/s16/runs.ts /tmp/s16gen/d/http/runs.ts
cp spike/s16/workflows.edited.ts /tmp/s16gen/d/http/workflows.ts
(cd /tmp/s16gen/d && npm install && npx tsc --noEmit -p .)
pg_ctlcluster 16 main start                           # any Postgres 16
su postgres -c "psql -c \"ALTER USER postgres PASSWORD 'postgres'\" -c 'CREATE DATABASE wfspike'"
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/wfspike GEN=/tmp/s16gen/d S=/tmp/s16log
mkdir -p $S && bash spike/s16/scenarios.sh
```
`CRASH_AFTER=<step>|undo:<step>` makes the process `SIGKILL` itself right after that step's transaction commits.

## RAN vs faked
RAN (2026-11-30, local Postgres 16, node 22): A forward resume 105→106 exactly once; B crashed `create` undone 105→0; C 422 `{"step":"third"}`, bal 0; D crash mid-undo resumes at `first`, bal 0; planted leak (replay from ordinal 0) gives 215 ≠ 106.
FAKED / not built: `/transfer-bg` stands in for a relay-claimed `on(e)` run (no event, no outbox, no inbox); saved values are only the inputs (no `let`s); no transient-error retry on forward steps; no lease heartbeat during a long step (the CAS fences it instead); E's redelivery answers 500 (unique violation) instead of the existing run; no tenant/origin written; `step_committed` logs bypassed; no cross-database send / outcome reply; no migration — the table is created at boot.
