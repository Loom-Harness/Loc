# Order.confirm — POST /api/orders/{id}/confirm

Runs the operation `confirm` on one `Order` row (context `Orders`), loaded by the path's id, and saves the row.

## Who may call it

- Anyone: the deployable does not require sign-in.

## Order of checks

Each check runs only when the ones before it pass; the first refusal answers.

1. Load the row by id through the read scope — 404 `problem.not-found` when it is missing or outside the caller's scope.
2. `If-Match`, when sent, names the stored version — 409 `problem.version-conflict` when stale, 400 `problem.malformed-if-match` when malformed.
3. The writes below are checked and stored; a rule that fails refuses the whole request.

## What it writes

### Order (update)

- Invariant `lines.count > 0` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Orders.Order.rule.confirmedOrderMustHaveLines`.
- Invariant `customerId check customerId.trim().length > 0` on every insert and update — refused 422 `problem.field-invalid`, `errors[].code` = `Orders.Order.rule.customerIdIsRequired`.
- Precondition `isMutable()` before the body runs — refused 422, `errors[].code` = `Orders.Order.rule.onlyDraftOrdersCanBeConfirmed`.
- Precondition `lines.count > 0` before the body runs — refused 422, `errors[].code` = `Orders.Order.rule.orderMustHaveAtLeastOneLine`.
- `OrderLine.productId` must name an existing `Product` row — 422 `problem.dangling-reference` otherwise.

The row and its reference checks commit in one transaction.

Raises `OrderConfirmed` once its writes commit.

## Concurrency

- `If-Match` is optional.  Absent or `*`: no client check, but the save is still guarded on the version the row was loaded at, so a write that loses a race answers 409.
- Accepted forms: `"3"`, `W/"3"`, `3`.  Anything else: 400 `problem.malformed-if-match`.
- A version other than the stored one: 409 `problem.version-conflict`.

## Statuses

| Status | Meaning |
| --- | --- |
| 204 | No Content |
| 400 | `If-Match` is malformed (`problem.malformed-if-match`) |
| 404 | no such row in the caller's scope (`problem.not-found`) |
| 409 | the row changed since the client read it (`problem.version-conflict`) |
| 415 | Unsupported Media Type |
| 422 | a rule refused the request (`problem.field-invalid`); a reference names no row in its scope (`problem.dangling-reference`) |

Every refusal this page names is `application/problem+json` with the `code` given.  The `code` of a framework fault (an unknown route, a wrong method) is not part of the contract.
