# Tool library: one app grown over ten releases

`releases/` holds the model as it stood at each release, `main.ddd` the head, and
`migrations/` the chain recorded along the way. Every release was recorded and applied
to one PostgreSQL 18 database that kept its rows, and read back through the running api.

Some steps in `main.ddd` are workarounds; the issues they stand for are linked from the
growth-simulation issue under the January 2027 re-evaluation.
