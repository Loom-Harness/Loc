# Spike S15: generating attack cases from the plan facts

Spike material for #6378–#6385 and #6376. The report is on #6378. This is not merged, not wired into CI, and has no tests of its own. The build packet redoes every proof.

Base: `main` @ `f51343a1`.

## Files
| file | what it is |
|---|---|
| `attacks.test.ts` | The generator, run through vitest so it can import `src/` TypeScript. It reads `entrySurface` → `rowScopes` → `classifyTenantStance`, plus request shapes from the IR, and writes a JSON list of cases: request, principal, expected refusal. |
| `run-attacks.mjs` | The replay runner. It seeds rows as tenant A (`acme`) through the create routes, replays each case as tenant B (`globex`) over HTTP using the dev-stub `x-dev-claims` header, and prints FAIL/SKIP lines plus a tally. |
| `surface.test.ts` | Dumps `entrySurface` for a list of corpus features. It produced `surfaces.json`, which the coverage matrix in the report comes from. |
| `to.ddd` | `test/fixtures/corpus/tenancy-owned.ddd` with `__PLATFORM__` replaced by `node`. |
| `to2.ddd` | `to.ddd` plus a tenant-owned `Doc` with a `scan: File?` field on a `localDisk` objectStore, and a keyed workflow `Review`. These add the `fileDownload` and `workflowInstances` / `workflowInstance` entry kinds. Its test blocks were cut off. |
| `atk-tenancy-owned.json`, `atk-to2.json` | Generated cases: 93 and 123. |
| `run-output.md` | The results as observed. |

## Reproduce
```bash
npm install && npx tsc -b
# 1. generate the cases
FEAT=tenancy-owned OUT=/tmp/atk-to.json npx vitest run --config spike/s15/vitest.config.mts spike/s15/attacks.test.ts
SRC=spike/s15/to2.ddd OUT=/tmp/atk-to2.json npx vitest run --config spike/s15/vitest.config.mts spike/s15/attacks.test.ts
# 2. real Postgres 16 (here: the distro binaries; a `postgres:16` container works the same way)
P=/var/tmp/s15pg; mkdir -p $P && chown postgres $P
su postgres -c "/usr/lib/postgresql/16/bin/initdb -D $P/data -A trust -U postgres"
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D $P/data -o '-p 5433 -k $P' -l $P/log start"
psql -h 127.0.0.1 -p 5433 -U postgres -c 'create database "primary"'
# 3. generate and boot the node backend (the backend migrates itself on boot)
node bin/cli.js generate system spike/s15/to2.ddd -o /tmp/gen-to2
(cd /tmp/gen-to2/d && npm install && DATABASE_URL=postgres://postgres@127.0.0.1:5433/primary DEV_AUTH=1 PORT=4400 npx tsx index.ts &)
# 4. replay (needs psql on PATH: the instance cases seed a row through it)
node spike/s15/run-attacks.mjs /tmp/atk-to2.json http://localhost:4400
```
Before each run, start from a fresh `primary` database. The runner's instance case writes to `billing.reviews` directly.

## What was RAN and what was faked
- **RAN:** case generation from the plan facts, on `main` as of the base commit.
- **RAN:** the generated node backend booted on real Postgres 16 (not PGlite), and every case replayed over HTTP.
- **RAN:** the planted leak. In the generated `d/db/read-scopes.ts` I replaced the body of `invoiceScope` with `undefined`, rebooted, and 22 cases went red. That edit was made by hand with `sed` and is not part of this folder.
- **FAKED — workflow instance seeding:** `Review` has no HTTP start route, so the runner inserts the instance row with `psql`.
- **FAKED — "no principal":** the dev-stub answers a request with no header as its built-in admin. A null tenancy claim (`{"tenantId":null}`) stands in for the anonymous caller. The forged, expired and other-audience token cases need an OIDC fixture and were **not** run.
- **Not run:** the other four backends, P-2 (gate ladder; waits on #6744), P-3 (mask points; waits on #6744), and the non-HTTP entry kinds.
- **Known weakness:** seeds are shared across a run, so one failure cascades into later cases (as seen with the planted leak). A real runner seeds per case with a fresh tenant pair.
