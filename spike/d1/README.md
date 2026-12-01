# Design D1 — opaque built-ins (#6654). Probes only; never merged.

Base: origin/main a5aacca2.

- `base.ddd` — today's surface for the one opaque built-in record that already ships (`AuditEntry` via `Orders.history(id)`, a `Timeline` page) plus a durable channel. Parses clean.
- `variants.py` → `variants-output.txt` — splices each proposed `DeadLetter` spelling into `base.ddd` twice: as-is (main has no `DeadLetter`, so it fails with the diagnostic shown) and with a hand-declared TWIN of the shape the built-in library would hold (to prove the reading/calling/gating grammar is today's, unchanged). Run: `npx tsc -b && python3 spike/d1/variants.py`.
- `variants/v9-write-gate-twin.ddd` — `write DeadLetter requires …`: parse error (no such rule form).
- `variants/v10.ddd` — a page reading a queryHandler: `loom.ui-read-unresolved`.
- `split.ddd` / `same.ddd` — one context on two deployables, on two storages / on one storage. `split-generated.txt` — what `generate system split.ddd` writes: two databases, each with the module's whole schema; d2 differs from d only by the Accounts files.
