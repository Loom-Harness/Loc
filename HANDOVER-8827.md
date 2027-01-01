# Handover: #8827, `rowSecurity: on` on node

Delete this file before the last pull request lands. Settled design: #8824 (comment of 1 January 2027), `docs/tenancy.md` ("Row-level security") and `docs/decisions/D-ROW-SECURITY.md`.

## Branches, each on top of the one before

| Branch | State |
|---|---|
| `claude/8827-row-security-switch` | PR 1, #9350: the switch, its checks, the chain record. Done |
| `claude/8827-row-security-policies` | PR 2, #9351: policy file, migrator step, platform role, start-up and `/ready` checks. Done |
| `claude/8827-row-security-work` | PR 3, #9352: every statement runs as its caller. Done, waits for the review of the stack |

They land in one train. With PR 2 and without PR 3, an app that says `on` reads no tenant rows.

## PR 4: shares and memberships

With the switch on, these corpus fixtures fail, and no other one with a tenancy does:

| Fixture | Needs |
|---|---|
| `policy-row-rules`, `policy-row-rules-scaffolded`, `hand-written-tenant`, `tenant-links-sharing` | the rows a share opens, and the share rows addressed to the caller (`shareProof`), with their child tables |
| `registry-founded`, `tenant-membership`, `fold-operating-org` | the caller's own memberships in other tenants: the registry's read rule looks them up. Needs the caller's id as a second setting beside `loom.tenant`, set in `row-seat.ts` |

A write through a share names the row's tenant, not the caller's. The `check` of the policy has to allow it, or the save runs in the row's tenant.

## PR 5: the runs in both states

- The corpus on both adapters, the conformance gate, the leak sweep; each planted leak that drops a tenant filter is stopped by the database.
- How I ran the corpus by hand: a copy of `test/behavioral/run-mikroorm.mjs` that adds `rowSecurity: on` to each `kind: state` resource whose context takes it (`ddd parse` says which), and starts the app with `DATABASE_URL` on a login that owns nothing and `MIGRATOR_DATABASE_URL` on the owner. A context that keeps an event log alone needs a `kind: state` resource added to carry the switch.
- `ddd test` and the node tier run on PGlite as a superuser, so no policy holds there (`src/util/platform-role-sql.ts`). To have them hold, the session has to become a plain login after the migrations, and the owner again for seeds and the test reset.
- Not run with the switch on: `cache-by-id-redis` (needs Docker), PostgreSQL before 16, and the hand-written checks of `run-mikroorm.mjs` except the operator jobs.

## PR 6

Docs and the skeleton contract.

## Good to know

- A killed run leaves its server behind (it is started detached), and its open transaction blocks the next reset of that database.
- PGlite: `reset session authorization` does nothing; use `set session authorization postgres`.
- `test/kit/node-row-seat.test.ts` mocks a kit module, so it is in `MOCKED` of `vitest.config.ts`.
- `src/diagnostics/messages/system.ts` is at its limit of 600 lines.
- Turning the switch off: once the chain has recorded it, a model that says nothing is refused, also after `off`, since a database may have skipped that release.
