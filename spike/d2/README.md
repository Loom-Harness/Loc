# Spike D2 — share record (#6372) and extern fixtures (#6675)

Base: origin/main a5aacca2.  Node behavioural leg (`cd test/behavioral && node run.mjs <id>`).

## #6372
- `policy-row-rules.escalation.ddd` — the corpus fixture + one test: a grantee with a
  READ share creates its own `CategoryShare { write: true }` in its own org and then
  updates the owner's category.  RAN on node: the update succeeds ("Pwned"), and the
  owner sees 1 share (the forged one is invisible to it).
- `policy-row-rules.anchored.ddd` — the same with `s.tenantId == c.tenantId` added to
  the three rules (SharedWithMe takes the Product).  RAN: the forged write share opens
  nothing (404); without the spike test the fixture's own e2e passes and the wire golden
  matches byte-for-byte.
- `c-structural.ddd` / `a-macro.ddd` — candidate rewrites, `ddd parse` OK on main.
  `b-marker.ddd` — a capability declared inside the context fails to parse (it must be
  at system level); the marker itself needs no grammar.

## #6675
Commit "spike(d2): corpus fixture ships a hand-written node extern impl": `hatches/<id>/node/`
beside the corpus is copied into the output dir before `ddd scaffold`, so scaffold skips the
file and generate wires it.  RAN: the api tier passes (commit + rollback-on-throw); with the
hatch tree moved aside the same test fails (501).  The wire golden diverges (re-record).
