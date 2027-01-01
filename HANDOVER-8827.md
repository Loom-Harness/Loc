# Handover: #8827, `rowSecurity: on` on node

Delete this file before the last pull request lands. Settled design: #8824 (comment of 1 January 2027), `docs/tenancy.md` ("Row-level security") and `docs/decisions/D-ROW-SECURITY.md`.

## Branches, each on top of the one before

| Branch | State |
|---|---|
| `claude/8827-row-security-switch` | PR 1, #9350: the switch, its checks, the chain record. Done |
| `claude/8827-row-security-policies` | PR 2, #9351: policy file, migrator step, platform role, start-up and `/ready` checks. Done |
| `claude/8827-row-security-work` | PR 3, #9352: every statement runs as its caller. Done |
| `claude/8827-row-security-shares` | PR 4: the rows a share or a membership opens beyond their tenant. Done |

They land in one train, after one review. With PR 2 and without PR 3, an app that says `on` reads no tenant rows; without PR 4 it does not find shared rows.

## PR 5: the runs in both states

- The corpus: `LOOM_BH_ROW_SECURITY=on node run-mikroorm.mjs` in `test/behavioral`, also with `LOOM_BH_PERSISTENCE=drizzle` (README there). Shards need a database and a port each.
- Still to do: the conformance gate, the leak sweep and the planted leaks with the switch on. They run on PGlite as a superuser, so no policy holds there (`src/util/platform-role-sql.ts`): they need a real Postgres and `asAppLogin` (`test/behavioral/row-security.mjs`).
- A CI leg for these runs needs a workflow edit, which the owner has to approve.

## PR 6

Docs and the skeleton contract.

## Good to know

- Run the corpus from a worktree of its own: the CLI refuses to start while a `src/` file is newer than the build, and the cases then error.
- A killed run leaves its server behind (it is started detached), and its open transaction blocks the next reset of that database.
- PGlite: `reset session authorization` does nothing; use `set session authorization postgres`.
- `test/kit/node-row-seat.test.ts` mocks a kit module, so it is in `MOCKED` of `vitest.config.ts`.
- `src/diagnostics/messages/system.ts` is at its limit of 600 lines.
- Turning the switch off: once the chain has recorded it, a model that says nothing is refused, also after `off`, since a database may have skipped that release.
