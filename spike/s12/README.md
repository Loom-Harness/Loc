# Spike S12: one delivery table (wave 5, #6245)

Base: `origin/main` @ `f51343a1b69a1d2b89dd34a54de8eb93472580cf`. Scratch only; never merge. Report: `REPORT.md` (also posted on #6245).
No `src/` file is changed on this branch. The outbox reshape used for the migration probe is `migrate/outbox-reshape.patch`; it was applied, run and reverted.

## What is RAN vs faked
- RAN: `proto/run.mjs`, 14 checks, against real Postgres 17. Each of 3 mutations fails the checks named in REPORT.md.
- Faked:
  - The broker is an in-memory retained log with per-group offsets (`memoryBroker` in `delivery.mjs`). There is no real redis, rabbitmq or kafka.
  - The listeners are hand-written SQL stand-ins for the generated fold, an audit listener, and `Fulfil.create`. The plan facts are hand-written objects (`salesPlan` / `shipPlan`).
- Not wired into the generated Hono app. `models/spike.ddd` is the generated project the stand-ins mirror. Regenerate it with step 2 below.
- Not run: command (`handler`) rows, and the other four backends.

## Repro
```bash
# 1. Postgres
dockerd --registry-mirror=https://mirror.gcr.io >/tmp/dockerd.log 2>&1 &   # wait for `docker info`
docker run -d --name spikepg -e POSTGRES_PASSWORD=pw -p 55432:5432 postgres:17-alpine
# 2. (optional) today's generated output, to compare _outbox / relay
npx tsc -b && node bin/cli.js generate system spike/s12/models/spike.ddd -o /tmp/s12-out
# 3. the prototype: 14 checks
cd spike/s12/proto && npm i && node run.mjs
# 4. mutations (copy aside, mutate, run, copy back)
cp delivery.mjs /tmp/d.orig
sed -i 's/AND (d.order_key IS NULL OR NOT EXISTS (/AND (TRUE OR NOT EXISTS (/' delivery.mjs; node run.mjs | grep FAIL; cp /tmp/d.orig delivery.mjs
sed -i 's/  UNIQUE (message_id, destination)  /  CHECK (true)  /; s/ON CONFLICT (message_id,destination) DO NOTHING//' delivery.mjs; node run.mjs | grep FAIL; cp /tmp/d.orig delivery.mjs
sed -i 's/await c.query("ROLLBACK TO SAVEPOINT h");//' delivery.mjs; node run.mjs | grep FAIL; cp /tmp/d.orig delivery.mjs
# 5. migration probe (from repo root; revert the patch afterwards)
mkdir /tmp/mig && cp spike/s12/models/spike.ddd /tmp/mig/ && (cd /tmp/mig && node $OLDPWD/bin/cli.js migrate add initial spike.ddd)
cp src/system/migrations-builder.ts /tmp/mb.orig && git apply spike/s12/migrate/outbox-reshape.patch && npx tsc -b
(cd /tmp/mig && node $OLDPWD/bin/cli.js migrate add delivery spike.ddd)                       # -> loom.migration-ambiguous-rename on _outbox
(cd /tmp/mig && node $OLDPWD/bin/cli.js migrate add delivery spike.ddd --allow-destructive)   # -> migrate/*_sales_delivery.json
cp /tmp/mb.orig src/system/migrations-builder.ts && npx tsc -b
# 6. grammar probes: lA (no knobs: refused by the channel/storage matrix), lB (field-less `on`: 2 validator errors),
#    lC (channel `tenant:` parse error), lD (`published event` parse error)
for f in spike/s12/models/l?.ddd; do node bin/cli.js parse $f; done
```
