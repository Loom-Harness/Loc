# Spike S19 — sibling (cross-context) reads: the three read paths on node

Base: origin/main `f51343a1`. Report: issue #6551 (comment). Never merged.

## Repro (RAN)
```bash
npm install && npx tsc -b
(cd test/behavioral && npm ci)                       # drizzle, pglite, hono, esbuild
node bin/cli.js parse spike/s19/models/same.ddd       # OK (2 warnings)
node bin/cli.js parse spike/s19/models/two-postgres.ddd  # loom.datasource-multiple-storages
node bin/cli.js parse spike/s19/models/two-sqlite.ddd    # loom.target-unsupported (also -mysql, -inMemory)
node bin/cli.js generate system spike/s19/models/same.ddd -o spike/s19/gen-same
cp -r spike/s19/gen-same spike/s19/gen-join && (cd spike/s19/gen-join/d && patch -p2 < ../../patches/a-one-sql-join.patch)
cp -r spike/s19/gen-same spike/s19/gen-port && (cd spike/s19/gen-port/d && patch -p2 < ../../patches/b-read-port.patch)
for v in same join port; do node spike/s19/scripts/harness.mjs spike/s19/gen-$v/d spike/s19/runs/run-$v.json; done
```
(`runs/run-today.json` = gen-same.)  If `patch -p2` misses, the patches are `diff -ruN gen-same/d gen-X/d`; apply from `spike/s19` with `patch -d gen-X/d -p2`.

The harness boots `createApp` on PGlite with the generated migrations and the dev-stub verifier
(`x-dev-claims`), seeds two tenants as `manager`, then reads `GET /api/customers/:id` and
`GET /api/projections/orders_with_name` as `manager`, `clerk`, `intern` (tenant T1) and logs
every SQL statement PGlite receives.  In port mode a SECOND PGlite stands in for the producer's
other storage (customers rows copied there) — Loom cannot model that today.

## Results (RAN)
| path | queries / request | clerk sees `email` (masked) | intern (gate refuses) sees `name` | other-tenant customer |
|---|---|---|---|---|
| today (bulk-load by ids + merge) | 2 (= 1 + 1 per join) | **yes — leak** | **yes — leak** | null ✔ |
| (a) one SQL LEFT JOIN, producer part in ON / columns | 1 | null ✔ | null ✔ (0 joins issued) | null ✔ |
| (b) read port, batched distinct ids, 2nd db | 2 (1 own + 1 port), intern 1 | null ✔ | null ✔ | null ✔ |

Cross-tenant foreign id save: 201 (today, unchecked).  Edited files typecheck (`tsc --noEmit`; the only errors left are missing dev types for `pg`/`drizzle-kit`, unrelated).

## READ only
- `db/read-ports/customer-read-port.ts` `visibleIds` (the 518 save check) — written, not exercised.
- Row rules (`own`/`when`) in the ON clause — by construction (`customerScope()` is the producer's whole read scope), not exercised.
- The four other backends — subagent read + spot checks; see the report.
