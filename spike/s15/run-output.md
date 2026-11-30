# Run output (node backend on Postgres 16, `main` @ f51343a1, 2026-11-30)

These results were copied from the terminal during the spike session.

## `atk-tenancy-owned.json` (93 cases)
```
SKIP P-1 UNDERIVED GET /api/invoices/by_number/{n} → body/param scope not derivable from facts
{"pass":92,"fail":0,"skip":1}
```
Checked by hand: tenant A created invoice `SECRET-9`. `GET /api/invoices/by_number/SECRET-9` returned `[]` as tenant B and the row as tenant A.

The first run modelled "no principal" as `{"id":null}`. That gave 26 false FAILs: the dev-stub only refuses a null *tenancy* claim, and it accepts a null `id` claim for `id: guid` (`/api/auth/me` → `{"id":null,"tenantId":"admin"}`). The runner was corrected to use `{[claim]: null}`.

## Planted leak: `invoiceScope` → `undefined` in the generated `db/read-scopes.ts`
```
FAIL P-1 cross-tenant-by-id GET /api/invoices/{id} → 200 {"id":"…","number":"atk-A","amountDue":7,"rowVersion":1}
FAIL P-9 absent-id GET /api/invoices/{id} → 404|about:blank|Not Found|problem.not-found vs 200|||
FAIL P-1 cross-tenant-by-id DELETE /api/invoices/{id} → 204 ""
FAIL P-9 refused-write-changes-nothing … (404->404: the row had been deleted by B)
FAIL P-1 cross-tenant-list-metamorphic GET /api/invoices → A sees:false B sees:false
… plus 13 cascaded "seed Payment as A: 422 … references a record that does not exist"
{"pass":70,"fail":22,"skip":1}
```

## `atk-to2.json` (123 cases; `to2.ddd`)
```
FAIL P-1 cross-tenant-file-download GET /files/{key} → upload 201 key=5ea751e0-…; B download 200 tenant-A-secret
FAIL P-1 cross-tenant-instance-list GET /api/workflows/review/instances → 200 [{"invId":"01a22de9-…"}]
FAIL P-1 cross-tenant-instance-by-key GET /api/workflows/review/instances/{id} → 200 {"invId":"01a22de9-…"}
SKIP P-1 UNDERIVED GET /api/invoices/by_number/{n} → body/param scope not derivable from facts
{"pass":119,"fail":3,"skip":1}
```
Time for the 123 cases: 665 ms.

The three FAILs are the open issues #6280 (file download) and #6284 (workflow instances). For both entry kinds the plan's `rowScopes` names a scope (`fileHolder` Doc:read, `workflowInstance`), and the node emitter does not apply it. Read in the generated code: `readReviewInstances` runs `db.select().from(schema.reviews)` with no filter, and `reviews` has no tenant column.

## Other observations (RAN)
- `/metrics` and `/openapi.json` both answer 200 to an anonymous request. For `/metrics`, ruling 470 calls for a scrape token, but it is not built yet (#6377).
