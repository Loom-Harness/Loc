# Spike S20 — built-ins as aggregates (#6654 … #6661)

Base: origin/main f51343a1. No `src/` edits. Never merged.

## Files
- `models/s20-tenancy-probe.ddd` — tenantOwned + audited aggregate + stateful workflow; reads machinery as a second tenant (`as { tenantId: "globex" }`).
- `models/s20-builtin-proto.ddd` — the workflow-instance built-in written by hand as the ordinary aggregate `unfold` would print (`CollectRun with tenantOwned`, no crudish), + `policy { read CollectRun requires … }`, a criterion queryHandler, a `QueryView`/`Table` page on a `web` deployable.
- `variants/base.ddd` + `variants/run.sh <name> <MARKER> <text>` — splices a proposed spelling into a base model and runs `ddd parse`. Output: `parse-variants.txt`.
- `run-node-tenancy-probe.txt`, `run-node-builtin-proto.txt` — run output.

## Repro (RAN)
    npx tsc -b
    spike/run-node.sh                       # both models on the node PGlite tier
    cd spike && for f in variants/v-*.ddd; do node ../bin/cli.js parse $f; done   # spellings (v-*.ddd are written by run.sh)
    node bin/cli.js generate system spike/models/s20-builtin-proto.ddd -o /tmp/proto && (cd /tmp/proto/web && npm i && npx tsc --noEmit -p .)

## Results
RAN (node):
- `GET /workflows/collect/instances` as another tenant: returns the other tenant's row (expected 0, got 1).
- `GET /workflows/collect/instances/{key}` as another tenant: 200 with the other tenant's state.
- `GET /invoices/{id}/history` as another tenant: 404 (scoped through the entity read). Control `GET /invoices` as another tenant: 0 rows.
- Prototype: hand-written built-in aggregate — gate (403 without permission), tenant scope (0 rows for globex), route and handler work unchanged; generated React page typechecks.
RAN (parse): policy targets are bare IDs (`read Billing.Invoice` = parse error); `read/deny/allow write on <workflow>` = `loom.policy-unknown-aggregate`; `Accounts.events(a)` = `loom.unresolved-type` (honest); `payload: json` parses; a workflow name is not a type (`Collect paged` refused); `AuditEntry` as aggregate name refused (keyword); one context on two deployables with two different postgres storages parses with no diagnostic.
READ: per-backend inventory in the issue comment.
