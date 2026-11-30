# Spike S17: authorization narrowing grammar, `crossTenant` events, `as tenant o { … }` (#6372)

Base: origin/main `f51343a1`. No `src/` edits. Report: issue #6372.

## Repro (RAN)
```bash
npx tsc -b
# parse table for every step-3b spelling (models/s*.ddd)
for f in spike/models/s*.ddd; do node bin/cli.js parse $f; done      # -> run-parse-table.txt
node bin/cli.js parse spike/models/p1-timer-unignored-read.ddd          # -> run-p1-unignored-read.txt
node bin/cli.js generate system spike/models/base.ddd -o spike/out/base-node
node bin/cli.js generate system spike/models/s5-bare-where.ddd -o spike/out/s5
# Postgres + execute the generated node reactor
dockerd --registry-mirror=https://mirror.gcr.io &   # then: docker run -d --name s17pg -e POSTGRES_PASSWORD=pg -e POSTGRES_DB=app -p 55432:5432 postgres:17
(cd spike/out/base-node/d && npm install && cp ../../../scripts/p-node-*.ts . \
  && DATABASE_URL=postgres://postgres:pg@localhost:55432/app npx tsx p-node-timer.ts \
  && DATABASE_URL=postgres://postgres:pg@localhost:55432/app npx tsx p-node-ignoring.ts)
# variants p2-timer-create-noaudit / p3-timer-events: generate the same way, run p-node-timer.ts against fresh DBs p2/p3
```
Outputs: `run-node-timer*.txt`, `run-node-ignoring.txt`, `run-node-*-scope-excerpt.txt`.

## READ
- `cross-backend-probe.md`: dotnet/java/python/elixir generation was RAN; the behaviour is READ from the generated code.
- `raw/`: the plan, the digest and the issue comments, as fetched.
