# Handover: #8827, `rowSecurity: on` on node

Delete this file before the last pull request lands. Settled design: #8824 (comment of 1 January 2027), `docs/tenancy.md` ("Row-level security") and `docs/decisions/D-ROW-SECURITY.md`.

## Branches, each on top of the one before

| Branch | State |
|---|---|
| `claude/8827-row-security-switch` | PR 1, #9350: the switch, its checks, the chain record, the warning when it goes on. In train 13 |
| `claude/8827-row-security-policies` | PR 2, #9351: policy file, migrator step, platform role, start-up and `/ready` checks. In train 13 |
| `claude/8827-row-security-work` | PR 3, #9352: every statement runs as its caller. In train 13 |
| `claude/8827-row-security-shares` | PR 4, #9369: the rows a share or a membership opens beyond their tenant. In train 13 |
| `claude/8827-row-security-runs` | PR 5, #9378: the corpus fixture `row-security`, and the sweep and the conformance gate with the switch on. Open |

## Left

- **PR 6**: the docs and the skeleton contract (the policy SQL and the one-line contract for other stacks in the skeleton bundle; the table classes in the generated system documentation; the second proof of promise P-1). Goes to a fresh session.
- **A nightly job** for the heavier runs. It needs a workflow edit, and the owner is asked. The commands are in `docs/conformance.md` ("With `rowSecurity: on`").
- Not run yet: PostgreSQL 17 and 18.

## What runs in the normal CI

- `test/fixtures/corpus/row-security.ddd`: typechecked and booted on both adapters. Its policies hold on the MikroORM leg alone, which has a real Postgres; on PGlite the app's login is a superuser.
- `row-seats`, `row-shares` and `row-rollout` at the end of `run-mikroorm.mjs`, with policies on both adapters.

## Good to know

- Six servers fail the conformance gate over the corpus the same way with the switch off; another session has them.
- Run the corpus from a worktree of its own: the CLI refuses to start while a `src/` file is newer than the build, and the cases then error.
- A killed run leaves its server behind (it is started detached), and its open transaction blocks the next reset of that database. A killed sweep or gate run leaves `.leaks-*` or `.conform-*` in `test/behavioral`, and vitest then finds the generated tests in them.
- PGlite: `reset session authorization` does nothing; use `set session authorization postgres`.
- `test/kit/node-row-seat.test.ts` mocks a kit module, so it is in `MOCKED` of `vitest.config.ts`.
- `src/diagnostics/messages/system.ts` is at its limit of 600 lines.
- Turning the switch off: once the chain has recorded it, a model that says nothing is refused, also after `off`, since a database may have skipped that release.
