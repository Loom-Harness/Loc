# Briefs: system `TenantGated`, deployable `d`

One brief per unit of work. Hand-written from the compiler's plan facts for this spike
(`entrySurface`: principal, tenancy stance, rows read/written, gate ladder, `requires`
predicates; plus facts marked *[not a plan fact]* that were taken from the model text or the
reference behaviour). Shapes and statuses are in `openapi.json`; the tests that judge each
unit are in `e2e/`.

## Rules that apply to every unit

1. **Gate order** (every unit evaluates its checks in this order, stopping at the first refusal):
   `authn` → `requires` (row-independent gates) → `load` (the row, through the tenant floor) → `version` → work → save (invariants) → commit.
   - `authn` refused: 401. Malformed credential: 400.
   - `requires` refused: 403 — **before** the row is loaded, so a refused caller gets 403 even for an id that does not exist.
   - `load` finds no row the caller may see: 404 `problem.not-found`.
   - `version`: if the request carries `If-Match` (`"<n>"`, `W/"<n>"`, `<n>` or `*`), it must equal the row's `rowVersion`, else 409 `problem.version-conflict`; malformed `If-Match` 400. No header: no check. Every successful write increments `rowVersion` by 1 (new rows start at 1). `GET` by id sends `ETag: "<rowVersion>"`.
   - Body validation (missing/wrongly typed fields): 422 `problem.field-invalid` with `errors[].pointer` (`/field`); malformed JSON 400 `problem.malformed-body`.
2. **Tenancy** (`tenancy by user.tenantId of Organization`). The tenant of a request is the principal's `tenantId` claim.
   - `tenantOwned` aggregates (`Invoice`, `Payment`) carry a hidden `tenant_id` column. On create it is **stamped from the principal**, never from the body (an extra `tenantId` in a body is ignored). Every read, list, find, update, operation and delete sees only rows whose `tenant_id` equals the caller's tenant; a row of another tenant behaves exactly as if it did not exist (404 with the same body shape; absent from lists and counts).
   - `crossTenant` aggregate (`Plan`): no tenant column; every tenant sees every row.
   - Registry (`Organization`): the tenant registry. A caller sees only the `Organization` row whose `id` equals its `tenantId` claim (as text). Create is allowed; the created row is then generally invisible to its creator (its id is not the creator's tenant). *[the self-scope rule is not a plan fact: only the stance `registry` is]*
3. **References** (`invoice: Invoice id`, `plan: Plan id?`, `to: Invoice id`) are admitted only if the referenced row exists **and the caller may see it** under rule 2; otherwise 422 `problem.dangling-reference` with `params.type` = the aggregate being written (`Billing.Payment`). *[not in `entrySurface`; from the reference behaviour]*
4. **Invariants** are checked on every write of the row (create, update, operations), before anything is saved. A failure is 422 `problem.field-invalid`, one `errors[]` entry per broken rule: `{ pointer: "/<field>", message: <messages.en.json text>, code: "<Ctx>.<Agg>.rule.<name>", params: {<field>: <value>} }`, and nothing is written. *[invariants are not on the plan ladder; the error shape is from the reference behaviour]*
5. Delete of a row still referenced by another row (e.g. an `Invoice` a `Payment` points at): 409 `problem.referenced-in-use`.
6. Lists (`GET /api/<aggs>`) answer `{ items, page, pageSize, total, totalPages }`, `page` 1-based (query `page`, `pageSize`, default 20), `totalPages` = `ceil(total / pageSize)` (0 when empty). Order: not specified by the model.

## Billing.Invoice (`tenantOwned`, invariant `amountNotNegative: amountDue >= 0`)

| Unit | Route | Principal / ladder | Rows | Does | Success |
|---|---|---|---|---|---|
| create | `POST /api/invoices` | caller; authn | writes Invoice (stamp tenant) | insert `{number, amountDue}`; invariant | 201 `{id}` |
| getById | `GET /api/invoices/{id}` | caller; authn, load | reads Invoice (floor) | — | 200 `{id, number, amountDue, rowVersion}` + ETag |
| find | `GET /api/invoices` | caller; authn, load | reads Invoice (floor) | paged list | 200 page |
| update | `POST /api/invoices/{id}/update` | caller; authn, load, version | reads+writes Invoice (floor) | replace `number`, `amountDue` (both required); invariant | 204 |
| destroy | `DELETE /api/invoices/{id}` | caller; authn, load, version | reads+writes Invoice (floor) | delete (409 if a Payment references it) | 204 |
| writeOff | `POST /api/invoices/{id}/write_off` | caller; authn, **requires `currentUser.role == "agent"`** (403), load, version | reads+writes Invoice (floor) | `amountDue := 0` | 204 |
| defer | `POST /api/invoices/{id}/defer` | caller; authn, load, version | reads+writes Invoice (floor) | body `{reason}` required; returns the tagged union variant `Deferred` | 200 `{type: "Deferred", reason}` |
| owed | `POST /api/invoices/{id}/owed` | caller; authn, load, version | reads Invoice (floor) | returns `amountDue` | 200 bare JSON integer |
| listInvoicesByNumber | `GET /api/invoices/by_number/{n}` | caller; authn | reads Invoice (floor **and** `number == n`) | declared query handler | 200 JSON array of Invoice (not paged) |

Note: the model also lets the generic `update` set `amountDue` without the `writeOff` gate (the compiler warns `loom.update-gate-suggestion`); that is the model's choice, implement it as written.

## Billing.Plan (`crossTenant`)

create / getById / find / update / destroy exactly like Invoice's (fields `code`, `monthlyPrice`), no tenant floor, no invariant, no operations.

## Billing.Payment (`tenantOwned`)

| Unit | Route | Ladder | Does | Success |
|---|---|---|---|---|
| create | `POST /api/payments` | authn | `{invoice, plan?, amount}`; references by rule 3 | 201 `{id}` |
| getById / find / destroy | as Invoice | | | `{id, invoice, plan, amount, rowVersion}` (`plan` `null` when absent) |
| update | `POST /api/payments/{id}/update` | authn, load, version | `{invoice, plan?, amount}`, rule 3 | 204 |
| relink | `POST /api/payments/{id}/relink` | authn, load, version | body `{to}`; `invoice := to`, rule 3 | 204 |

## Workflow `payInvoice`

`POST /api/workflows/pay_invoice`, body `{inv, amt}`. Principal: caller; tenancy: caller's tenant. Creates one `Payment { invoice: inv, amount: amt }` stamped with the caller's tenant, in one transaction; `inv` is admitted by rule 3 (422 otherwise). Answers 204.

## Accounts.Organization (tenant registry)

create / getById / find / update / destroy like Plan's (field `name`), under the registry rule (rule 2).

## Infrastructure (public, no principal)

`GET /health` 200, `GET /ready` 200 when ready, `GET /openapi.json` (serve `openapi.json`), `POST /__test/reset` (see HARNESS.md). `GET /metrics` may answer 404.
