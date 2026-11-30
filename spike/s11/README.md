# Spike S11: extern / webhook binding / `bytes` / ports (#6363, #6367, #6368)

Base: `origin/main` @ `f51343a1`. Report: `report.md` (posted on #6363). No `src/` edits.
Everything below was RAN unless marked READ in the report; nothing is faked.

## Repro

```bash
npx tsc -b                                  # the CLI refuses a stale build
cd spike/s11
for f in *.ddd; do echo "== $f"; node ../../bin/cli.js parse $f; done
```

Expected parse outcomes:

| Models | Outcome |
|---|---|
| `v1_prefix`, `v2_infix` | OK |
| `v3_infix_gate` | refused: `requires` not allowed on a handler |
| `v4_after_sig`, `v5_after_sig_body` | `Unexpected 'extern'` (row 262's spelling) |
| `v6_infix_body`, `v7_prefix_body` | `loom.extern-handler-has-body` |
| `ext2`, `ext4` | `loom.union-position`: an extern handler cannot return `T or E` (`src/language/validators/unions.ts:57`) |
| `ext3` | the same `T or E` return on a bodied handler: OK |
| `w1_binding`, `w6_header_only` | `loom.route-send-binding-unsupported` |
| `w2_bytes`, `w3_bytes_plain` | parse error / "Unknown type 'bytes'" |
| `w5_astenant` | parse error at `as` |
| `w4_requires_true` | its one error is `loom.workflow-load-array-unsupported`, from the unbounded `Accounts.all()` read |
| `p1_port` | parse error at `port` |
| `p3_verb_query` | effect in a query handler is only a *suggestion* (row 371 says error) |

`gen.sh <name> '<handler decl>'` regenerates one `v*` variant and parses it.

## Booted runs (node, local Postgres 16 on :5433)

```bash
P=/usr/lib/postgresql/16/bin
mkdir -p /var/tmp/pgs && chown postgres /var/tmp/pgs
su postgres -c "$P/initdb -D /var/tmp/pgs/data -A trust -U postgres && $P/pg_ctl -D /var/tmp/pgs/data -o '-p 5433 -k /tmp' -l /var/tmp/pgs/log start"
psql -h /tmp -p 5433 -U postgres -c 'create database app'
node ../../bin/cli.js generate system ext.ddd -o /tmp/s11out   # refuses: hatch files missing
node ../../bin/cli.js scaffold ext.ddd -o /tmp/s11out
node ../../bin/cli.js generate system ext.ddd -o /tmp/s11out
cd /tmp/s11out/d && npm install && DATABASE_URL=postgres://postgres@localhost:5433/app PORT=4010 npx tsx index.ts &
curl -X POST localhost:4010/api/orders -H 'content-type: application/json' -d '{"code":"A"}'   # stub: 501 problem.not-implemented
curl localhost:4010/api/quotes/X                                                               # stub: 501
```

Then copy `hatch/place-order-handler-handler-impl.ts` over `/tmp/s11out/d/application/` and restart the server:

| Request | Answer |
|---|---|
| `{"code":"A"}` | 200; row present in `sales.orders` |
| `{"code":"BAD"}` | 500 `problem.internal`; rolled back, no row |
| `content-type: application/octet-stream` | 415 |

A dead upstream (`p2_verb_cmd.ddd`, generated the same way, `PAY_URL` unset) answers 500 `problem.internal` with `fetch failed`, not 502.
